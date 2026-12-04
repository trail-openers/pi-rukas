/**
 * exec-tree — spawn a shell command in its own process group and kill the WHOLE
 * group when it has to.
 *
 * `execFile`/`exec` kill only the direct child. A verify command is a shell
 * pipeline whose grandchildren (bun test workers, cargo, a hung MCP server
 * under a stdio transport) keep running, keep holding the pipe open, and can
 * pin a /work driver forever. This is the one place the driver kills processes,
 * and it deliberately does NOT scrub the environment — callers decide what the
 * child sees; it only guarantees the kill reaches the tree.
 */

import { type ChildProcess, spawn } from "node:child_process";

export interface ExecTreeOpts {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  /** Default 10 MiB — a test suite can legitimately exceed the old 1 MiB. */
  maxBuffer?: number;
  /**
   * The shell the argv-less form runs under; absent, the platform default. The
   * driver's ExecFn type declares this as a string and this executor is the one
   * that actually runs it, so the two must agree: a narrower type here makes
   * every execp-as-ExecFn seam in the driver fail to check.
   */
  shell?: string;
  /**
   * argv form: the executable runs directly with these arguments and `cmd` is
   * the label used in error messages only. Same process-group discipline.
   */
  argv?: string[];
  /** Tests shorten the SIGTERM → SIGKILL grace; production omits it. */
  killGraceMs?: number;
  /**
   * Tests only: handed the pump for each stream as it is built, so a test can
   * read the counts the executor actually recorded instead of recomputing them
   * from its own chunk arithmetic.
   */
  observeStreamBound?: (b: StreamBound) => void;
  /**
   * #2799 — read past `maxBuffer` instead of killing the child for being chatty.
   *
   * OPT-IN, and only the develop verify gate and the product-smoke gate take it:
   * every other caller (and every test that does not name it) keeps the `exec`
   * contract byte for byte, overflow kill included. On overflow the child keeps
   * running and both streams keep being drained — a full pipe stalls a child, so
   * stopping the read is how a bound turns into a hang — while the pump keeps the
   * head and the newest {@link OVERFLOW_TAIL_BYTES}, whole chunks at a time, and
   * counts every byte the child wrote.
   *
   * The verdict then comes from the child's own exit: code 0 resolves normally and a
   * non-zero exit rejects with its REAL code (`killed: false`, `code` the child's,
   * `outputTruncated` naming what was dropped) — never `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`
   * and never `overflow`, which are the KILL shape and would report a chatty run as a
   * killed one. Drain mode deliberately never stamps `overflow`: every consumer of
   * that field reads it BEFORE the exit code — the lean classifiers
   * (`lean/verify-steps.ts`, `lean/verify-roster-command.ts`) answer "the output bound
   * broke it" the moment they see it, and `isTimedOutKill` refuses a timeout reading
   * for it — so a drained run stamped that way would lose both its verdict and its
   * hang report. The dropped middle is a fact about how much is QUOTED, and it rides on
   * {@link ExecTreeError.outputTruncated} instead.
   *
   * The wall-clock path is untouched: a real hang still kills the group and still
   * settles with `timedOutKill: true` and its `treePid`.
   */
  drainOverflow?: boolean;
}

/**
 * #2799 — the two halves an overflow-drained stream retains. The head answers
 * "what was this run doing"; the tail answers "how did it end" and is the half a
 * gate's failing lines live in. The tail is the budget a drained run may keep,
 * so it also sets the output bound the verify gates pass — see
 * `VERIFY_GATE_MAX_BUFFER`. It is not a share of a caller's `maxBuffer`:
 * `maxBuffer` is only the trip wire that decides a run printed too much to quote
 * whole.
 */
export const OVERFLOW_HEAD_BYTES = 256 * 1024;
export const OVERFLOW_TAIL_BYTES = 3 * 1024 * 1024;

export type ExecTreeError = Error & {
  code?: number | string | null;
  /**
   * #1427 — true on EITHER kill path: the wall-clock timeout OR a maxBuffer overflow.
   */
  killed?: boolean;
  /**
   * #1427 — the group this function killed at its TIMEOUT. Set on the TIMEOUT
   * kill path only — a maxBuffer overflow is a kill but not a hang, so a report
   * about processes the gate never stalled on would be a false claim.
   */
  timedOutKill?: boolean;
  /** #1427 — which stream exceeded `maxBuffer` when the run was overflow-killed. */
  overflow?: string;
  /**
   * #2799 — the stream's TRUE byte count when the run was overflow-KILLED (the
   * non-drain path), paired with {@link overflow} and set on no other shape.
   */
  overflowBytes?: number;
  /**
   * #2799 — what {@link ExecTreeOpts.drainOverflow} dropped from the middle of a
   * stream, on a run the executor did NOT kill. The only overflow-shaped field a
   * drained run carries: `overflow`/`overflowBytes` stay reserved for a kill caused
   * by the bound, because every classifier reads those before the exit code.
   *
   * `omitted` counts the units the pump counted — JavaScript string length, i.e.
   * UTF-16 code units of the decoded stream — which is why every message quoting
   * it says characters, not bytes.
   */
  outputTruncated?: { stream: "stdout" | "stderr"; omitted: number };
  signal?: NodeJS.Signals | null;
  cmd?: string;
  stdout?: string;
  stderr?: string;
  /** #1427 — pid of the killed process group, for the hang report. */
  treePid?: number;
};

/** SIGTERM → SIGKILL grace, matching the child-Pi kill in spawn-caps.ts. */
const KILL_GRACE_MS = 5_000;

/** Signal the child's whole process group; fall back to the child alone. */
function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // No such group (already gone), or a platform without process groups.
    child.kill(signal);
  }
}

/**
 * One stream under a bound: everything the child wrote while the copy fit, then the
 * head and the newest bytes, with the middle dropped whole.
 *
 * The ring is the shape `rpc-oneshot-child.ts`'s stdout pump uses. Three budgets,
 * and only the first is a verdict:
 *
 * - `limit` is the TRIP WIRE, and the only bound a non-draining caller's pump answers
 *   to: it decides `overflowed()`, and `overflowed()` is what kills that caller's
 *   child. It may sit below the retention budgets — a drained run retains head + tail
 *   while its trip wire is the smaller bound the gate was given.
 * - `headBytes` bounds the head — the front of the copy, the answer to "what was this
 *   run doing". A chunk that crosses the budget contributes only the bytes up to it.
 * - `tailBytes` bounds what may be held after the head, and the newest bytes are the
 *   ones kept: a gate's failing lines live in the tail.
 *
 * So a drained run retains at most `headBytes + tailBytes` plus the slack of one
 * chunk, and a non-draining caller passes `headBytes == tailBytes == maxBuffer`:
 * everything up to the bound and nothing past it, which is the copy `exec` kept.
 *
 * What is GIVEN UP is decided by the retention budgets, not the trip wire: eviction
 * starts once the copy is past head + tail. Asking `limit` that question would evict
 * from a drained run whose retained copy still fits inside its own budgets, and the
 * elision notice would then name a middle as dropped that the caller still holds.
 *
 * Eviction is oldest-first and whole-chunk, because cutting inside a chunk is how a
 * retained tail starts mid-token. The one exception is a chunk bigger than the tail
 * budget, which keeps only its newest bytes: a whole chunk cannot be evicted without
 * emptying the ring, and a ring that never evicts its newest chunk retains unbounded
 * bytes on a child that writes in blocks.
 *
 * `total()` counts every byte the child wrote — kept, evicted or clipped — so an
 * omitted middle is a number a caller can quote rather than a silence.
 */
export interface StreamBound {
  /** Feed one decoded chunk from the child's stream. */
  push(d: string): void;
  /**
   * Which stream this pump reads, carried so a message about the run can name it
   * without the caller pairing a pump to a label by convention.
   */
  readonly stream: "stdout" | "stderr";
  /** True once a chunk left the copy past the bound it was built with. */
  overflowed(): boolean;
  /** Every byte the child wrote, kept or dropped. */
  total(): number;
  /** What the ring holds now — what `text()` renders. */
  keptBytes(): number;
  /** The head the copy still holds: its front, at most the head budget. */
  headBytes(): number;
  /** What the caller never sees: the middle that was dropped, once there is one. */
  omitted(): number;
  /** The retained bytes: the head, then the newest chunks that still fit. */
  text(): string;
}

export function createStreamBound(
  stream: "stdout" | "stderr",
  limit: number,
  headBytes: number,
  tailBytes: number,
  observed?: (b: StreamBound) => void,
): StreamBound {
  const chunks: string[] = [];
  /** Everything the ring holds right now. */
  let kept = 0;
  /** Every character the child wrote, kept or dropped — what the elision notice quotes. */
  let total = 0;
  let overflowed = false;
  /** Bytes given up by eviction, so the head's size can be reported honestly. */
  let givenUp = 0;
  /** Head and tail budgets differ only for a draining run; see the head fill below. */
  const draining = headBytes !== tailBytes;
  const push = (incoming: string): void => {
    // Counted from the chunk as the child wrote it, before any clipping below: what the
    // ring drops is not less the child WROTE, and both the elision notice and the
    // overflow sentence quote this number.
    total += incoming.length;
    // A chunk that lands exactly on the bound is not an overflow: a run that wrote
    // precisely `maxBuffer` is one the caller can read whole, and killing it — or
    // telling it that part of its output went unseen — would be the #2799 defect in a
    // new costume. So the trip wire asks whether MORE than `limit` has arrived, which
    // for both shapes is `total`: the copy a caller was promised is bounded by that
    // bound, so a pump whose ring has stopped growing is not a pump whose run stopped
    // writing. It is monotone (`>= 0`, and only ever set once): a trip wire that could
    // fall back below the bound would un-report a flood it had already stamped into the
    // caller's stream, which is what a draining ring does as eviction gives the middle
    // up.
    if (total > limit) overflowed = true;
    // What the copy may hold. A draining run may hold its head and its tail, which are
    // the budgets above; a non-draining caller is owed exactly what `exec` handed it and
    // nothing else — the first `limit` characters, so its ceiling is the bound itself.
    const ceiling = draining ? headBytes + tailBytes : Math.min(limit, headBytes);
    if (kept >= ceiling) {
      // The copy is already at its ceiling: this chunk is counted above and kept nowhere.
      // This early return is the non-drain contract's whole content — a pump that fell
      // through here into the tail ring would append the crossing chunk's remainder and
      // hand the caller a copy LONGER than the bound it was given.
      return;
    }
    // The head is filled first, to its budget, and only then does the tail start
    // accepting chunks. That ordering is what holds the head at `headBytes` whatever
    // size the chunks arrive in, and why it can be derived rather than tracked: the
    // head is the front of the copy, and it is given up only once the whole copy is
    // over budget — so `headBytes()` says what is actually still there, not what was
    // once accepted.
    let d = incoming;
    // The head is trimmed to its budget, not left to sit past it: a chunk that
    // arrives with room for only some of it contributes exactly that much, so
    // `headBytes` is a promise about the copy and not a rounding of it. Without the
    // trim the copy would keep head + one chunk and every byte of head past the
    // budget would be quoted while the elision notice said it was dropped.
    if (kept < headBytes) {
      const room = Math.min(headBytes, ceiling) - kept;
      if (d.length <= room) {
        chunks.push(d);
        kept += d.length;
        return;
      }
      chunks.push(d.slice(0, room));
      kept += room;
      // A non-draining caller has nothing left to take — its ceiling is the head's own
      // budget — so the crossing chunk's remainder is dropped, not kept as tail.
      if (!draining) return;
      d = d.slice(room);
    }
    // What reached this point is the part of the chunk past the head, and only a
    // draining run can get here. A chunk bigger than the tail budget keeps only its
    // newest bytes: a whole chunk cannot be evicted without emptying the ring, and a
    // ring that never evicts its newest chunk retains unbounded bytes on a child that
    // writes in blocks (the shape `rpc-oneshot-child.ts`'s stdout pump uses).
    const retained = d.length > tailBytes ? d.slice(d.length - tailBytes) : d;
    chunks.push(retained);
    kept += retained.length;
    // Nothing is given up while the copy fits head + tail, so a run the caller could
    // read whole reaches it byte for byte. Past that the oldest bytes go first and
    // the newest are kept: a gate's failing lines live in the tail. Eviction is
    // whole-chunk — cutting inside a chunk is how a retained tail starts mid-token —
    // and the floor of one chunk is what stops the loop emptying the ring.
    while (kept > headBytes + tailBytes && chunks.length > 1) {
      const oldest = chunks.shift();
      if (oldest !== undefined) {
        kept -= oldest.length;
        givenUp += oldest.length;
      }
    }
  };
  const b: StreamBound = {
    stream,
    push,
    overflowed: () => overflowed,
    total: () => total,
    /** What the ring holds, which `text()` renders — the two must agree. */
    keptBytes: () => kept,
    /**
     * The head the copy still holds: its front, at most `headBytes` — and zero once
     * eviction has given the head up, which is what `text()` actually carries.
     */
    headBytes: () => Math.min(headBytes, Math.max(0, kept - givenUp)),
    /** What the caller never sees: the middle that was dropped, once there is one. */
    omitted: () => total - kept,
    /** The retained bytes: the head, then the newest chunks that still fit. */
    text: () => chunks.join(""),
  };
  observed?.(b);
  return b;
}
/**
 * The one-line notice {@link execTree} splices into an overflow-drained stream,
 * naming how many characters it dropped. A caller quoting the stream must be able to
 * say it quoted less than the child wrote; a silent cut is the defect this line
 * exists to make impossible.
 *
 * The tag is its own literal and NOT the driver's `[verify-output-overflow]` cap
 * label: this line sits inside the project's own stream, and a stream that merely
 * echoed the cap label would otherwise be able to route a cap or suppress a
 * corrective round it never caused.
 */
export function overflowMarker(stream: "stdout" | "stderr", omitted: number): string {
  return `\n[output elided] ${stream}: ${omitted} character(s) omitted between the head and the tail of this stream\n`;
}

export function execTree(
  cmd: string,
  opts: ExecTreeOpts = {},
): Promise<{ stdout: string; stderr: string }> {
  const maxBuffer = opts.maxBuffer ?? 1024 * 1024;
  const argv = opts.argv;
  const shown = argv ? [cmd, ...argv].join(" ") : cmd;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv ?? [], {
      cwd: opts.cwd,
      env: opts.env,
      // The argv form runs the executable with no shell at all; otherwise the named
      // shell runs the command string, and an unnamed one gets the platform default.
      shell: argv ? false : (opts.shell ?? true),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let killed = false;
    let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const drain = opts.drainOverflow === true;
    // A non-draining caller keeps the shape it always had: head and tail budgets both
    // equal the bound, so the copy holds exactly what it wrote up to the bound and the
    // crossing chunk's remainder is dropped, which is where `exec` stopped counting.
    // Nothing is evicted below the bound, and its overflow verdict comes from
    // `overflowed()`, never from the size.
    const headBytes = drain ? OVERFLOW_HEAD_BYTES : maxBuffer;
    const tailBytes = drain ? OVERFLOW_TAIL_BYTES : maxBuffer;
    const makeBound = (stream: "stdout" | "stderr"): StreamBound =>
      createStreamBound(stream, maxBuffer, headBytes, tailBytes, opts.observeStreamBound);
    const stdoutBound = makeBound("stdout");
    const stderrBound = makeBound("stderr");
    // The stream is named by the pump that overflowed, so the label in a message
    // and the bytes it describes come from one object and cannot be paired wrong.
    const settledWith = (): StreamBound | undefined =>
      stdoutBound.overflowed() ? stdoutBound : stderrBound.overflowed() ? stderrBound : undefined;
    // Drain mode splices the elision notice in where the middle was dropped, so a
    // quoted stream says it is not the whole run. Every other caller gets the
    // bytes it always got, untouched.
    const drainedText = (b: StreamBound, stream: "stdout" | "stderr"): string => {
      const text = b.text();
      if (!drain || !b.overflowed()) return text;
      const omitted = b.omitted();
      if (omitted <= 0) return text;
      const head = Math.min(b.headBytes(), text.length);
      return `${text.slice(0, head)}${overflowMarker(stream, omitted)}${text.slice(head)}`;
    };

    const settle = (spawnError?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const code = exited?.code ?? null;
      // #2799 — only a KILL caused by the output bound is the overflow shape. A
      // drained run is never one: the child ran to its own exit and the retained
      // head+tail carry what it printed, so its verdict is the exit code and the
      // dropped middle is recorded separately as `outputTruncated` (see
      // {@link ExecTreeError.outputTruncated} for why stamping `overflow` there
      // would cost a drained red its verdict and a drained hang its report).
      const overflowing = killed && !drain ? settledWith() : undefined;
      if (!spawnError && !killed && overflowing === undefined && code === 0) {
        resolve({
          stdout: drainedText(stdoutBound, "stdout"),
          stderr: drainedText(stderrBound, "stderr"),
        });
        return;
      }
      const err: ExecTreeError =
        spawnError ??
        (overflowing
          ? new RangeError(`${overflowing.stream} maxBuffer length exceeded`)
          : new Error(`Command failed: ${shown}\n${stderrBound.text()}`));
      // #2799 — a drained rejection carries the child's REAL exit code: the run
      // completed, so `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` would report a kill that
      // never happened and hide the verdict the child reached. A `killed` run whose
      // bound is what killed it (`overflowing` set) keeps that code; a `killed` run the
      // WALL CLOCK stopped is not an overflow, and reports its own status like any
      // other kill — that is the non-drain shape the base executor had.
      if (overflowing !== undefined) err.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      else if (!spawnError) err.code = code;
      err.killed = killed;
      // #1427 — the two kill paths are distinct facts and both are reported:
      // `killed` says the group was signalled, `timedOutKill` says the wall clock
      // (not the output bound) is what signalled it. An oversized-output run is not
      // a hung run.
      err.timedOutKill = killed && overflowing === undefined;
      if (overflowing !== undefined) {
        // The name and the count come off the same pump, which is what makes the
        // sentence below true of the stream whose bytes it quotes.
        err.overflow = overflowing.stream;
        err.overflowBytes = overflowing.total();
      } else if (drain) {
        // A drained run's only overflow-shaped fact: which stream was longer than
        // this function can quote, and how many characters of its middle were
        // dropped. Not a kill, not a no-verdict event — the exit code above is the
        // verdict, and this rides alongside it.
        //
        // Stamped only when something WAS dropped. A run can cross the trip wire and
        // still be quoted whole — its copy fits head + tail, so nothing was elided —
        // and an elision record naming zero is a claim that a middle went unseen in a
        // stream the caller holds entire.
        for (const b of [stdoutBound, stderrBound]) {
          if (b.overflowed() && b.omitted() > 0) {
            err.outputTruncated = { stream: b.stream, omitted: b.omitted() };
            break;
          }
        }
      }
      err.signal = exited?.signal ?? null;
      err.cmd = shown;
      err.stdout = drainedText(stdoutBound, "stdout");
      err.stderr = drainedText(stderrBound, "stderr");
      // #1427 — only a run this function KILLED AT ITS TIMEOUT carries the group it
      // killed: an overflow kill gets no tree snapshot, because a report about
      // processes the gate never stalled on is a false claim.
      if (killed && overflowing === undefined) err.treePid = child.pid;
      reject(err);
    };

    // Stop the whole tree. The promise then settles on the leader's exit rather
    // than on `close`: a straggler holding the pipe must not hold the driver.
    // Out of reach by construction: a descendant that left the group (`setsid`,
    // GNU `timeout` without `--foreground`).
    const stopTree = () => {
      if (killed) return;
      killed = true;
      killGroup(child, "SIGTERM");
      setTimeout(() => killGroup(child, "SIGKILL"), opts.killGraceMs ?? KILL_GRACE_MS).unref();
      if (exited) settle();
    };

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => stdoutBound.push(d));
    child.stderr?.on("data", (d: string) => stderrBound.push(d));
    if (!drain) {
      // The pre-#2799 contract for every caller that does not opt in: crossing the
      // bound kills the group. In drain mode there is no second listener at all —
      // the run's own exit is the verdict, and a pipe nobody reads would stall the
      // child the gate is waiting on.
      const killOnOverflow = () => {
        if (!killed && settledWith() !== undefined) stopTree();
      };
      child.stdout?.on("data", killOnOverflow);
      child.stderr?.on("data", killOnOverflow);
    }
    child.on("error", (err) => settle(err));
    child.on("exit", (code, signal) => {
      exited = { code, signal };
      // #2799 — a drained run settles on `close`, once both streams have handed over
      // everything the child wrote; only a kill settles early, on the exit.
      if (killed) settle();
    });
    child.on("close", () => settle());
    if (opts.timeout && opts.timeout > 0) timer = setTimeout(stopTree, opts.timeout);
  });
}

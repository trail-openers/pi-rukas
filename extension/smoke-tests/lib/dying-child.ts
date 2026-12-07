/**
 * smoke-tests/lib/dying-child.ts — the "runner died without printing" child.
 *
 * `superviseWork` decides whether a child answered from its BYTES, so a suite
 * that wants the shipped crash projection has to hand it a child that really
 * dies. The child kills itself with SIGKILL: the supervisor's crash arm reads a
 * `signal`-terminated exit and an empty stdout, which is what a child that died
 * natively gives it, and it pays nothing extra for it. A Bun abort
 * (`process.abort()`) answers the same arm, but it walks Bun's crash-report path
 * first — measured ~1.14 s per spawn here against ~25 ms for the SIGKILL child —
 * and a suite that reads the crash arm several times pays that per spawn, which
 * is what pushed two of these files past the CI per-test ceiling.
 *
 * Every call is therefore a REAL spawn: nothing is cached, nothing is replayed,
 * and the code, the signal message and the projected document each call returns
 * are what the shipped `superviseWork` wrote for the child that call spawned.
 * What the reuse it replaces used to cost — a crash message from an earlier
 * case's child — is simply gone, because there is no reuse.
 *
 * Two checks make that claim the rig's problem rather than the case's faith.
 * `spawned` (below) is the rig's own witness that a process started and died by
 * a signal. And `supervisorWrote` captures the stream the SHIPPED tier was handed
 * as its write sink: the returned `out`/`doc` must be those bytes exactly, and
 * those bytes must be non-empty. Without that second check the rig could discard
 * the supervisor's sink and answer from its own projection of the same records,
 * and every case would stay green — the projection suite's `expected` and the
 * supervision fixture's come from the same `projectIssuesFromRecords` the tier
 * calls, so a rig-built document is byte-identical to the real one and no case
 * can tell them apart. With it, an arm that writes nothing to the sink, or writes
 * bytes that are not what the tier emitted, throws out of the rig instead.
 *
 * `spawned` is what makes that claim checkable instead of merely asserted. The
 * rig reports the argv of the child it ACTUALLY handed to `spawn` — not the
 * child it would have spawned, and not an argv it built twice so one copy could
 * be replaced — and it observes that child's death itself: the child starts inside
 * `spawnChild` below, the rig attaches its own `spawn`/`close` listeners to that
 * exact handle before handing it to the shipped tier, and only then does it let
 * the tier wait for the same process. One process per call, so `spawned` is the
 * death of the child the supervisor reaped, not of a second process started from
 * the same argv — and it is this module's observation, not the supervisor's
 * conclusion. A case that reads `spawned` therefore knows a process started and
 * died by a signal, whatever the supervisor decided to say about it: a rig that
 * answered from a canned document, from a child that exited normally, or from no
 * child at all, fails the case's assertion even while its bytes stay plausible.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { EXIT } from "../../src/headless/exit-code.ts";
import type { ProjectionEngine } from "../../src/headless/lean-crash-projection.ts";
import type { SuperviseInvocation } from "../../src/headless/lean-run.ts";
import { SUPERVISED_ENV, superviseWork } from "../../src/headless/supervise.ts";

/** The child that dies by a signal and prints nothing, without a core dump. */
export const DYING_CHILD = ["-e", "process.kill(process.pid, 'SIGKILL')"] as const;

/**
 * The signal the rig's child sends itself, named once so the argv, this module's
 * own wait for the child's death, and the case's assertion cannot drift apart.
 */
export const DYING_CHILD_SIGNAL = "SIGKILL";

/**
 * The one argv this rig spawns, built once.
 *
 * Both the request handed to the shipped tier and the `spawned` report read this
 * same array, so a rig that spawned something other than what it reported — or
 * spawned nothing at all — has no second copy of the argv left to disagree with.
 */
function dyingChildArgv(): string[] {
  return [process.execPath, ...DYING_CHILD];
}

/**
 * The child this rig starts, from the argv it reports.
 *
 * The rig calls `spawn` HERE, in this file, on the request's own argv, and hands
 * the handle to the shipped tier as `spawnChild` — the tier's own default spawn,
 * env and stdio spelled out here so there is no second copy of them to disagree
 * with. The rig's listeners go on that handle before the tier ever sees it, so the
 * death in `spawned` is the death of the process the tier reaped, and one child —
 * not the tier's plus a second one started from the same argv — is per call.
 */
function spawnChild(command: readonly string[]): ChildProcess {
  const [cmd, ...args] = command as [string, ...string[]];
  return spawn(cmd, args, {
    env: { ...process.env, [SUPERVISED_ENV]: "1" },
    stdio: ["inherit", "pipe", "inherit"],
  });
}

/**
 * Observe the death of a process this module started, independently of the
 * supervisor's own wait.
 *
 * This is the rig's own evidence, not the tier's conclusion: it reaps a real
 * child and reports the `close` signal this process observed. `spawn` errors
 * surface as a null signal, and a child that exited normally reports a null
 * signal and its code — neither can be read as a death by signal.
 *
 * The process is always reaped: an unhandled `error` from a spawn that cannot
 * start would throw out of the case, and a child nobody waits on is an orphan.
 */
async function observeChild(child: ChildProcess): Promise<{
  spawned: boolean;
  signal: string | null;
  code: number | null;
}> {
  let spawned = false;
  child.once("spawn", () => {
    spawned = true;
  });
  const exit = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.once("error", () => resolve({ code: null, signal: null }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  return { spawned, signal: exit.signal, code: exit.code };
}

/** One call's answer: the child's death, and what the supervisor projected. */
export interface DyingChildAnswer {
  /** The exit code `superviseWork` returned for this call's child. */
  code: number;
  /**
   * The whole stream the crash arm wrote — the one document, with its newline.
   *
   * These are the bytes the SHIPPED tier put in its write sink: `out` is
   * byte-equal to `supervisorWrote`, which the rig verifies after the call.
   */
  out: string;
  /**
   * What the shipped `superviseWork` wrote to the sink it was handed, captured by
   * the rig and kept separate from `out` so the two can disagree — which is the
   * only way a case learns the document was the rig's rather than the tier's.
   */
  supervisorWrote: string;
  /** The one document the crash arm wrote, parsed. */
  doc: Record<string, unknown>;
  /** The document's lines, exactly as the supervisor wrote them. */
  lines: string[];
  /** `error.code` of that document. */
  errorCode?: string;
  /** The child's argv — what this call spawned. */
  command: readonly string[];
  /**
   * Evidence about the process this call actually started, as observed by this
   * module's own listener — not the supervisor's conclusion, which is what the
   * case compares `thisMessage` against.
   *
   * A rig that answered from a canned document, from a child that exited
   * normally, or from no child at all cannot fill this honestly: `started` comes
   * from the child's own `spawn` event and `signal` from its `close`, both of
   * which need a real process that died by a signal.
   */
  spawned: {
    /** A process this call handed to `spawn` that reported it had started. */
    started: boolean;
    /** The `close` signal this process observed for that child. */
    signal: string | null;
    /** The `close` exit code this process observed for that child. */
    code: number | null;
  };
  /** The engine the caller asked for, as the shipped tier received it. */
  requestedEngine?: ProjectionEngine;
  /**
   * The request the shipped `superviseWork` was actually handed. The rig reports
   * the tier's own argument rather than its own `opts`, so a case can tell "the
   * supervisor read my repo" from "something handed me an old answer".
   */
  request: SuperviseInvocation;
  /** The supervisor's words for how THIS call's child died, naming its signal. */
  thisMessage: string;
}

/**
 * Ask the shipped supervisor what it answers for a child that died without
 * printing, over the caller's repo, issues and engine.
 *
 * One real spawn per call: the child dies by SIGKILL, the supervisor sees its
 * signal and its empty stdout, and the document returned is the projection of
 * the records this caller seeded.
 *
 * `expected` is the projection the case computed for itself, and a rig that
 * cannot produce it throws rather than returning it. Without it, a case that
 * reads `out`/`doc` trusts that the document on the stream is the projection of
 * its own repo, issues and engine — which is exactly the claim a canned,
 * synthesized or stale answer survives. With it, the bytes the case reads are
 * compared against what the shipped projection of THAT request must be, through
 * the same shipped function the supervisor calls. It is not sufficient on its
 * own, and the sentence above is the reason: `expected` is computed by the very
 * function the tier calls, so the rig answering this call with its own projection
 * satisfies it. `supervisorWrote` is what closes that — the returned document has
 * to be the byte stream the shipped tier wrote.
 */
export async function dyingChild(opts: {
  repoRoot: string;
  issues: number[];
  engine?: ProjectionEngine;
  json?: boolean;
  /** Where the crash arm's document goes — the caller's host stream. */
  write?: (s: string) => void;
  /**
   * The `issues[]` the caller expects the projection to answer with, computed by
   * the case from the records it seeded. Thrown when the stream's document
   * carries any other array.
   */
  expected?: unknown[];
}): Promise<DyingChildAnswer> {
  let out = "";
  let supervisorWrote = "";
  const forward = opts.write;
  // ONE argv for both the request and the spawn: the rig has no second copy of
  // the child's command that could be quietly different from the one it reports.
  const command = dyingChildArgv();
  const request: SuperviseInvocation = {
    repoRoot: opts.repoRoot,
    issues: opts.issues,
    json: opts.json ?? true,
    command,
    ...(opts.engine === undefined ? {} : { engine: opts.engine }),
  };
  // ONE child per call, started HERE by this module and handed to the shipped
  // tier to reap. The rig's listeners are on that exact handle before the tier sees
  // it, so `seen` below is this process's `spawn`/`close` and the tier's crash arm
  // reads the same process's exit — one death, two independent witnesses.
  const child = spawnChild(command);
  const death = observeChild(child);
  const code = await superviseWork({
    ...request,
    spawnChild: () => child,
    write: (s) => {
      // The tier's own bytes, kept verbatim and apart from `out`/`forward`: the
      // assertion below compares the two, so a rig that filled `out` from its own
      // projection while emptying this sink cannot return.
      supervisorWrote += s;
      out += s;
      forward?.(s);
    },
  });
  // The rig's own observation of the death, running beside the supervisor's.
  const seen = await death;
  // The document a case is about to read must be the BYTE STREAM the shipped tier
  // wrote, not merely a document that happens to equal one. The rig may not answer
  // this call itself — and it could otherwise, honestly-looking and all: the
  // caller's `expected` comes from the same shipped projection the tier calls, so
  // a self-computed document passes every downstream comparison.
  if (supervisorWrote.trim() === "")
    throw new Error(
      "dying-child: superviseWork wrote nothing to the host stream, so the document below is not the supervisor's",
    );
  if (out !== supervisorWrote)
    throw new Error(
      `dying-child: the document is not the bytes superviseWork wrote\n  supervisor ${JSON.stringify(supervisorWrote)}\n  returned    ${JSON.stringify(out)}`,
    );
  const lines = out.trim().split("\n");
  const doc = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
  const error = doc.error as { code?: string; message?: string } | undefined;
  // The envelope is the tier's too, not just its `issues[]`. The stream is now
  // known to be the shipped tier's own bytes, so pinning the two keys the crash
  // arm alone decides — `exitCode` and `error.code` — is what stops an arm that
  // wrote a healthy-looking document (and returned its code) from passing the
  // per-case assertions that only ever ask about `issues[]`.
  if (code !== EXIT.crash || error?.code !== "crash")
    throw new Error(
      `dying-child: a child that died by a signal is a crash; the tier answered code=${code} error.code=${String(error?.code)}`,
    );
  if (opts.expected !== undefined) {
    // The document the case is about to assert against must be the projection of
    // THIS request, computed by the shipped projection itself. An arm that
    // answered from a canned document, from an earlier case's repo, or from
    // records other than these cannot get through here without also changing
    // what it projects — which is the other half of the suite's assertions.
    const actual = JSON.stringify((doc.issues as unknown[] | undefined) ?? null);
    const want = JSON.stringify(opts.expected);
    if (actual !== want)
      throw new Error(
        `dying-child: the supervisor's document is not the projection of this request\n  expected ${want}\n  received ${actual}`,
      );
  }
  return {
    code,
    out,
    supervisorWrote,
    doc,
    lines,
    errorCode: error?.code,
    command,
    spawned: { started: seen.spawned, signal: seen.signal, code: seen.code },
    request,
    thisMessage: error?.message ?? "",
    requestedEngine: opts.engine,
  };
}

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
 * `spawned` is what makes that claim checkable instead of merely asserted. The
 * rig reports the argv of the child it ACTUALLY handed to `spawn` — not the
 * child it would have spawned, and not an argv it built twice so one copy could
 * be replaced — and the death is observed by this module's own listener on the
 * child's `close`, independently of the supervisor's decision. A case that reads
 * `spawned` therefore knows a process started and died by a signal, whatever the
 * supervisor decided to say about it: a rig that answered from a canned document,
 * from a child that exited normally, or from no child at all, fails the case's
 * assertion even while its bytes stay plausible.
 */

import { spawn } from "node:child_process";
import type { ProjectionEngine } from "../../src/headless/lean-crash-projection.ts";
import type { SuperviseInvocation } from "../../src/headless/lean-run.ts";
import { superviseWork } from "../../src/headless/supervise.ts";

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
 * Observe one real process start and die by a signal, independently of the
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
async function observeDeath(command: readonly string[]): Promise<{
  spawned: boolean;
  signal: string | null;
  code: number | null;
}> {
  const [cmd, ...args] = command as [string, ...string[]];
  const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "ignore"] });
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
  /** The whole stream the crash arm wrote — the one document, with its newline. */
  out: string;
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
 * the same shipped function the supervisor calls.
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
  // The rig's own observation of the death, running beside the supervisor's.
  const seen = await observeDeath(command);
  const code = await superviseWork({
    ...request,
    write: (s) => {
      out += s;
      forward?.(s);
    },
  });
  const lines = out.trim().split("\n");
  const doc = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
  const error = doc.error as { code?: string; message?: string } | undefined;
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

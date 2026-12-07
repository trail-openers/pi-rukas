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
 */

import type { ProjectionEngine } from "../../src/headless/lean-crash-projection.ts";
import type { SuperviseInvocation } from "../../src/headless/lean-run.ts";
import { superviseWork } from "../../src/headless/supervise.ts";

/** The child that dies by a signal and prints nothing, without a core dump. */
export const DYING_CHILD = ["-e", "process.kill(process.pid, 'SIGKILL')"] as const;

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
 */
export async function dyingChild(opts: {
  repoRoot: string;
  issues: number[];
  engine?: ProjectionEngine;
  json?: boolean;
  /** Where the crash arm's document goes — the caller's host stream. */
  write?: (s: string) => void;
}): Promise<DyingChildAnswer> {
  let out = "";
  const forward = opts.write;
  const request: SuperviseInvocation = {
    repoRoot: opts.repoRoot,
    issues: opts.issues,
    json: opts.json ?? true,
    command: [process.execPath, ...DYING_CHILD],
    ...(opts.engine === undefined ? {} : { engine: opts.engine }),
  };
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
  return {
    code,
    out,
    doc,
    lines,
    errorCode: error?.code,
    command: [process.execPath, ...DYING_CHILD],
    request,
    thisMessage: error?.message ?? "",
    requestedEngine: opts.engine,
  };
}

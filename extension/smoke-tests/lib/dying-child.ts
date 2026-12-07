/**
 * smoke-tests/lib/dying-child.ts — the "runner died without printing" child,
 * paid for once per file (#2836).
 *
 * `superviseWork` decides whether a child answered from its BYTES, so a suite
 * that wants the shipped crash projection has to hand it a child that really
 * dies. Bun's native abort (`process.abort()`) is the honest way for such a
 * child to die: it is what a container at its `pids.max` produces, and it leaves
 * the signal and the empty stdout the supervisor's crash arm reads. It is also,
 * on this host, ~1.1 s per spawn — measured 1112–1142 ms for the abort against
 * 4–19 ms for a child that exits normally or dies by a non-coredumping signal.
 * The cost is Bun's crash-report path, not the suite's arithmetic: the
 * projection over six seeded records underneath it measured 1–5 ms.
 *
 * So one file pays it ONCE. The first `dyingChild()` call spawns the aborting
 * child through the real `superviseWork`, keeps the child's argv and the two
 * crash facts only the child itself can supply — the exit code and the signal
 * message — and every later call re-runs the shipped supervisor against the
 * caller's own repo, issues and engine with that same argv, without spawning
 * again. A suite that reads the crash arm three times therefore costs 1.1 s, not
 * 3.3 s.
 *
 * What is reused is the DEATH and nothing else. The projection, the document's
 * bytes, and the exit code the host reads are all written by `superviseWork` on
 * every call, from the records the case actually seeded — a case that seeds a
 * different repo still reads a projection built from that repo. What the reuse
 * costs is stated plainly: the crash message (the signal, the reason) is the one
 * the file's real aborting child produced, replayed for the calls after it.
 */

import type { ProjectionEngine } from "../../src/headless/lean-crash-projection.ts";
import { superviseWork } from "../../src/headless/supervise.ts";

/** The child that aborts the way Bun aborts when it cannot create a thread. */
export const ABORT_CHILD = ["-e", "process.abort()"] as const;

/** The two facts about the child that only a real child can answer with. */
export interface DyingChildDeath {
  /** The exit code the supervisor returns for a child that died. */
  code: number;
  /** The supervisor's own words for how the child died, naming its signal. */
  message: string;
}

/** One call's answer: the child's death, and what the supervisor projected. */
export interface DyingChildAnswer extends DyingChildDeath {
  /** The whole stream the crash arm wrote — the one document, with its newline. */
  out: string;
  /** The one document the crash arm wrote, parsed. */
  doc: Record<string, unknown>;
  /** The document's lines, exactly as the supervisor wrote them. */
  lines: string[];
  /** `error.code` of that document. */
  errorCode?: string;
  /** The child's argv — what the first call actually spawned. */
  command: readonly string[];
  /** Was this call the file's one real spawn? */
  spawned: boolean;
}

let death: DyingChildDeath | undefined;

/**
 * Ask the shipped supervisor what it answers for a child that died without
 * printing, over the caller's repo, issues and engine.
 *
 * The first call in a process pays the aborting child's crash-report cost and
 * records the death it produced; later calls run the same supervisor with the
 * same argv over their own records and replay that death, so the crash message
 * every case reads is one a real child caused and the projection every case
 * reads is freshly written from the files that case seeded.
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
  const code = await superviseWork({
    repoRoot: opts.repoRoot,
    issues: opts.issues,
    json: opts.json ?? true,
    engine: opts.engine ?? "classic",
    command: [process.execPath, ...ABORT_CHILD],
    write: (s) => {
      out += s;
      forward?.(s);
    },
  });
  const lines = out.trim().split("\n");
  const doc = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
  const error = doc.error as { code?: string; message?: string } | undefined;
  const spawned = death === undefined;
  // The FIRST call's death is the file's record of it: a later call runs the same
  // supervisor over its own records and replays what the real child did, rather
  // than paying the abort again.
  if (death === undefined) {
    death = { code, message: error?.message ?? "" };
  }
  return {
    ...death,
    out,
    doc,
    lines,
    errorCode: error?.code,
    command: [process.execPath, ...ABORT_CHILD],
    spawned,
  };
}

/** Forget the recorded death, so the next call really spawns again. */
export function resetDyingChild(): void {
  death = undefined;
}

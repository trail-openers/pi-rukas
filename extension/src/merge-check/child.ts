/** One writable developer seat in a scratch tree, including its continuation. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ContinuationOutcome,
  type DeveloperContinuationFn,
  spawnDeveloperContinuationChild,
} from "../developer-session-continuation.ts";
import { FIXER_ROLE } from "../lean/step-budget.ts";
import { adversarialChildBoundMs } from "../review-bounds.ts";
import { spawnSpecialist } from "../spawn.ts";
import type { DispatchResult } from "../types.ts";
import { cycleChildOpts } from "../work-cycle-trust.ts";
import { cleanupDriverWorktreeSync } from "../worktree-deletion-audit.ts";

export interface ChildSeams {
  spawn?: typeof spawnSpecialist;
  continueSession?: DeveloperContinuationFn;
}

export interface ChildSession {
  result: DispatchResult;
  continue: (prompt: string) => Promise<ContinuationOutcome>;
  close: () => void;
}

/** A session is told to wrap up at this point, and ended ten minutes later (`childBoundGraceMs`). */
const WRAP_UP_AT_MS = 20 * 60_000;
/** A continuation is not told to wrap up, only ended: it gets the time both together make. */
const CONTINUE_MS = 30 * 60_000;

/** Dispatch in the scratch cwd; the continuation resumes this same session. */
export async function dispatchChild(
  prompt: string,
  cwd: string,
  repoRoot: string,
  seams: ChildSeams = {},
): Promise<ChildSession> {
  const childTmp = mkdtempSync(path.join(tmpdir(), "merge-check-child-"));
  const writeFence = { root: cwd, repo: repoRoot, scratch: childTmp };
  try {
    const permission = cycleChildOpts({ headless: true });
    const result = await (seams.spawn ?? spawnSpecialist)(
      { role: FIXER_ROLE, prompt, cwd },
      {
        writeFence,
        sessionRepoRoot: repoRoot,
        processGroup: true,
        reviewerSeat: true,
        childBoundMs: WRAP_UP_AT_MS,
        ...permission,
      },
    );
    const boundMs = adversarialChildBoundMs() ?? CONTINUE_MS;
    return {
      result,
      continue: async (next) => {
        if (typeof result.transcriptPath !== "string" || result.transcriptPath === "")
          return { ok: false, reason: "no-session" };
        return (seams.continueSession ?? spawnDeveloperContinuationChild)({
          transcriptPath: result.transcriptPath,
          role: result.role,
          cwd,
          writeFence,
          boundMs,
          prompt: next,
          ...permission,
        });
      },
      close: () =>
        cleanupDriverWorktreeSync({ command: "merge-check/child.ts", target: childTmp }, () =>
          rmSync(childTmp, { recursive: true, force: true }),
        ),
    };
  } catch (err) {
    cleanupDriverWorktreeSync({ command: "merge-check/child.ts", target: childTmp }, () =>
      rmSync(childTmp, { recursive: true, force: true }),
    );
    throw err;
  }
}

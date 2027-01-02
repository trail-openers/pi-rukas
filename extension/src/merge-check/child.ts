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

export interface ChildSeams {
  spawn?: typeof spawnSpecialist;
  continueSession?: DeveloperContinuationFn;
}

export interface ChildSession {
  result: DispatchResult;
  continue: (prompt: string) => Promise<ContinuationOutcome>;
  close: () => void;
}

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
        childBoundMs: adversarialChildBoundMs(),
        ...permission,
      },
    );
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
          boundMs: adversarialChildBoundMs(),
          prompt: next,
          ...permission,
        });
      },
      close: () => rmSync(childTmp, { recursive: true, force: true }),
    };
  } catch (err) {
    rmSync(childTmp, { recursive: true, force: true });
    throw err;
  }
}

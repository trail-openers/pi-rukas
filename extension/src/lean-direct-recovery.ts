/** Small git reads shared by the direct step's handover and recovery decisions. */
import { changedSourceCount } from "./lean-direct-fold.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { lostWork, restoreWork } from "./lean/keep-work.ts";
import { NO_HOOKS } from "./lean/submodule-reads.ts";
import { traceWarn } from "./trace.ts";

/** The commit the branch holds, or `""` when git would not say. */
export async function readDirectHead(exec: BuildExec, wt: string): Promise<string> {
  return exec("git", {
    argv: [...NO_HOOKS, "rev-parse", "HEAD"],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  })
    .then((r) => (r?.stdout ?? "").trim())
    .catch(() => "");
}

/** Whether the first child left uncommitted changes at handover. */
export async function handoverHasUncommittedWork(exec: BuildExec, wt: string): Promise<boolean> {
  const status = await exec("git", {
    argv: [...NO_HOOKS, "status", "--porcelain"],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  return (status.stdout ?? "") !== "";
}

/** A checkpoint with remaining changes needs a partial-loss check before the fold.
 * `checkpoint` records the handover state; `head` reuses the read made there. */
export async function checkpointPartialLoss(
  exec: BuildExec,
  wt: string,
  base: string,
  protectedPaths: readonly string[] | undefined,
  checkpoint = false,
  head?: string,
): Promise<boolean> {
  const atHead = head ?? (await readDirectHead(exec, wt));
  if (!checkpoint && atHead === base) return false;
  const changed = await changedSourceCount(exec, wt, base, protectedPaths);
  return atHead === "" || changed < 0 || changed > 0;
}

/** Read the post-finisher head and decide whether recovery must run before the fold. */
export async function directCheckpointRecovery(
  exec: BuildExec,
  wt: string,
  base: string,
  protectedPaths: readonly string[] | undefined,
  saved: boolean,
  checkpointAtHandover: boolean,
): Promise<{ recovery: boolean; partial: boolean }> {
  const head = saved ? await readDirectHead(exec, wt) : "";
  const recovery = checkpointAtHandover || (head !== "" && head !== base);
  const partial =
    saved &&
    (await checkpointPartialLoss(exec, wt, base, protectedPaths, checkpointAtHandover, head));
  return { recovery, partial };
}

/** Decide whether saved work needs recovery and whether current paths must be overlaid. */
export async function directRecoveryDecision(
  exec: BuildExec,
  wt: string,
  issue: number,
  base: string,
  protectedPaths: readonly string[] | undefined,
  saved: boolean,
  checkpointAtHandover: boolean,
  cut: boolean,
  stashed: boolean,
): Promise<{ lost: boolean; allCurrent: boolean }> {
  const { recovery: checkpointRecovery, partial: checkpointPartial } =
    await directCheckpointRecovery(exec, wt, base, protectedPaths, saved, checkpointAtHandover);
  const partialSavedLoss = saved && !cut && (await lostWork(exec, wt, issue, base, true));
  if (!saved || !(cut || stashed || checkpointPartial || partialSavedLoss))
    return { lost: false, allCurrent: false };
  const lost =
    stashed || (await lostWork(exec, wt, issue, base, checkpointRecovery || partialSavedLoss));
  return {
    lost,
    allCurrent: (stashed && !cut) || checkpointPartial || partialSavedLoss,
  };
}

/** Put the saved tree back while retaining the finisher's current paths when requested. */
export async function restoreDirectWork(
  exec: BuildExec,
  wt: string,
  issue: number,
  base: string,
  branch: string,
  allCurrent = false,
): Promise<boolean> {
  traceWarn("lean/direct: the finisher lost the first child's work — putting it back");
  return restoreWork(exec, wt, issue, base, branch, true, allCurrent);
}

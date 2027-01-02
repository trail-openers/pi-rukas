/** Small git reads shared by the direct step's handover and recovery decisions. */
import { changedSourceCount } from "./lean-direct-fold.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { hasStashedWork, lostWork, restoreWork, saveWork } from "./lean/keep-work.ts";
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

export interface DirectHandover {
  saved: boolean;
  head: string;
  checkpoint: boolean;
  treeUncommitted: boolean;
}

/** Save the first child's tree without undoing its checkpoint commits. */
export async function handOverDirect(
  exec: BuildExec,
  wt: string,
  issue: number,
  headBefore: string,
): Promise<DirectHandover> {
  const onBase = await exec("git", {
    argv: [...NO_HOOKS, "merge-base", "--is-ancestor", headBefore, "HEAD"],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  })
    .then(() => true)
    .catch(() => false);
  if (!onBase) return { saved: false, head: "", checkpoint: false, treeUncommitted: true };
  const head = await readDirectHead(exec, wt);
  const checkpoint = head !== "" && head !== headBefore;
  const treeUncommitted = await handoverHasUncommittedWork(exec, wt);
  const saved = await saveWork(exec, wt, issue, headBefore).then(
    () => true,
    (err: unknown) => {
      traceWarn(`lean/direct: ${(err as Error).message}`);
      return false;
    },
  );
  return { saved, head, checkpoint, treeUncommitted };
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
  const committed =
    atHead === "" || atHead === base
      ? 0
      : await changedSourceCount(exec, wt, base, protectedPaths, atHead);
  return atHead === "" || changed < 0 || committed < 0 || changed > 0 || committed > 0;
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
    stashed ||
    checkpointPartial ||
    partialSavedLoss ||
    (await lostWork(
      exec,
      wt,
      issue,
      base,
      checkpointRecovery || partialSavedLoss || cut,
      cut && !stashed && !checkpointRecovery,
    ));
  return {
    lost,
    allCurrent: (stashed && !cut) || checkpointPartial || (partialSavedLoss && !cut),
  };
}

/** Probe the visit's stashes, decide recovery, and run the requested restore once. */
export async function recoverDirect(
  exec: BuildExec,
  wt: string,
  issue: number,
  base: string,
  protectedPaths: readonly string[] | undefined,
  saved: boolean,
  checkpointAtHandover: boolean,
  cut: boolean,
  restore: (allCurrent: boolean) => Promise<boolean>,
): Promise<{ lost: boolean; restored: boolean }> {
  const stashed = saved && (await hasStashedWork(exec, wt, issue, base));
  const decision = await directRecoveryDecision(
    exec,
    wt,
    issue,
    base,
    protectedPaths,
    saved,
    checkpointAtHandover,
    cut,
    stashed,
  );
  const restored = decision.lost ? await restore(decision.allCurrent) : false;
  return { lost: decision.lost, restored };
}

/** Put the saved tree back while retaining the finisher's current paths when requested. */
export async function restoreDirectWork(
  exec: BuildExec,
  wt: string,
  issue: number,
  base: string,
  branch: string,
  allCurrent = false,
  handoverHead?: string,
): Promise<boolean> {
  traceWarn("lean/direct: the finisher lost the first child's work — putting it back");
  return restoreWork(exec, wt, issue, base, branch, true, allCurrent, handoverHead);
}

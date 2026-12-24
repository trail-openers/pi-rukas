/** lean-direct-candidates — the candidate trees of the direct step: names, commit, hand-off and removal. */
import { rmSync } from "node:fs";
import path from "node:path";
import { gitQuiet } from "./lean/specify-reset.ts";
import { type ExecFn, worktreePath } from "./worktree.ts";

/** How many developer children the direct step runs, one candidate tree each. */
export const DIRECT_CANDIDATES = 3;

export function candidateName(issue: number, k: number): string {
  return `lean-${String(issue)}-c${String(k)}`;
}

export function candidateBranch(issue: number, k: number): string {
  return `lean/issue-${String(issue)}-candidate-${String(k)}`;
}

/** Remove every candidate tree and branch of one issue, registered or left behind by a killed visit. */
export async function removeCandidates(
  exec: ExecFn,
  repoRoot: string,
  issue: number,
): Promise<void> {
  for (let k = 1; k <= DIRECT_CANDIDATES; k++) {
    const wt = worktreePath(repoRoot, candidateName(issue, k));
    await gitQuiet(exec, repoRoot, ["worktree", "remove", "--force", wt]);
    await gitQuiet(exec, repoRoot, ["worktree", "prune"]);
    rmSync(wt, { recursive: true, force: true });
    await gitQuiet(exec, repoRoot, ["branch", "-D", candidateBranch(issue, k)]);
  }
}

/** Commit everything a candidate's child left in its tree. `false` when there is nothing to commit. */
export async function commitCandidate(exec: ExecFn, wt: string): Promise<boolean> {
  const status = await gitQuiet(exec, wt, ["status", "--porcelain"]);
  if (status === undefined || status.stdout.trim() === "") return false;
  await gitQuiet(exec, wt, ["add", "-A", "--"]);
  const committed = await gitQuiet(exec, wt, [
    "commit",
    "--no-verify",
    "-q",
    "-m",
    "direct: candidate attempt",
  ]);
  return committed !== undefined;
}

/** Put a candidate's changes on the run's tree, uncommitted, for the fold to read. */
export async function takeCandidateTree(
  exec: ExecFn,
  wt: string,
  base: string,
  branch: string,
): Promise<boolean> {
  const listed = await gitQuiet(exec, wt, [
    "diff",
    "--no-renames",
    "--name-status",
    "-z",
    base,
    branch,
  ]);
  if (listed === undefined) return false;
  const fields = listed.stdout.split("\0").filter((f) => f !== "");
  const written: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const status = fields[i] ?? "";
    const rel = fields[i + 1] ?? "";
    if (status === "D") rmSync(path.join(wt, rel), { force: true });
    else written.push(rel);
  }
  if (written.length === 0) return true;
  const checked = await gitQuiet(exec, wt, ["checkout", branch, "--", ...written]);
  return checked !== undefined;
}

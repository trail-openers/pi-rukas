/** lean-direct-candidates — the candidate trees of the direct step: names, commit, hand-off and removal. */
import { rmSync } from "node:fs";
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

/**
 * Commit everything a candidate's child left in its tree. `true` when the branch then differs from the
 * base, so work the child committed itself counts too. The identity is given here and signing is off:
 * the commit is local and temporary, and a host without either must not lose the candidate.
 */
export async function commitCandidate(exec: ExecFn, wt: string, base: string): Promise<boolean> {
  await gitQuiet(exec, wt, ["add", "-A", "--"]);
  await gitQuiet(exec, wt, [
    ...["-c", "user.name=pi-rukas", "-c", "user.email=pi-rukas@localhost"],
    ...[
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--no-verify",
      "-q",
      "-m",
      "direct: candidate attempt",
    ],
  ]);
  const changed = await gitQuiet(exec, wt, ["diff", "--name-only", base, "HEAD"]);
  return changed !== undefined && changed.stdout.trim() !== "";
}

/** Put a candidate's content on the run's tree, uncommitted, for the fold to read; deletions included. */
export async function takeCandidateTree(exec: ExecFn, wt: string, branch: string): Promise<void> {
  await gitQuiet(exec, wt, ["restore", `--source=${branch}`, "--staged", "--worktree", "--", "."]);
}

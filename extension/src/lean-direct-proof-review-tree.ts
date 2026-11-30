/**
 * lean-direct-proof-review-tree — the git facts the proof review guards: the head it reviewed, read
 * everywhere it can move.
 *
 * The scratch tree shares the run repo's refs and its remotes, so the reviewer child or a check it
 * names can move the run's branch without touching the run's worktree. The step therefore reads the
 * branch at every place it lives — origin itself, the remote-tracking ref, the local branch, the run
 * worktree's HEAD — before the child runs and again after the child and after the checks. Any
 * difference is "the head moved", and the step never reports `done` over a head it did not review.
 */
import type { ReviewDeps } from "./lean/review-args.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";

/** Where the branch lives, as one comparable string; an unreadable place reads as `?`. */
export async function headSnapshot(
  deps: ReviewDeps,
  repoRoot: string,
  issue: number,
  branch: string,
): Promise<string> {
  const read = async (cwd: string, argv: string[]): Promise<string> =>
    (await gitQuiet(deps.exec, cwd, argv))?.stdout.trim().split(/\s/)[0] ?? "?";
  return [
    `origin=${await read(repoRoot, ["ls-remote", "origin", `refs/heads/${branch}`])}`,
    `tracking=${await read(repoRoot, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`])}`,
    `local=${await read(repoRoot, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`])}`,
    `worktree=${await read(specifyWorktreePath(repoRoot, issue), ["rev-parse", "HEAD"])}`,
  ].join(" ");
}

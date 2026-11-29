/**
 * lean-tree-inputs — the refusals a lean worktree refuses BEFORE it touches git.
 *
 * `resetWorktreeToBase` reads an empty branch as "own no branch, check out detached", so a run whose
 * branch was never derived would land its work on a HEAD no later step can name; an empty base has
 * nothing to be created at. The primitive guards its own inputs rather than leaving one caller to
 * remember the guard, and the checks live here so the tree module stays about git.
 */
import { SpecifyResetError } from "./lean/specify-reset.ts";

/** The run cannot name its tree: refuse it by name, before an exclude entry or a git call. */
export function assertLeanTreeInputs(
  issue: number,
  fromRef: string,
  branch: string,
): void {
  if (fromRef.trim() === "")
    throw new SpecifyResetError(
      `cannot prepare the worktree for issue ${String(issue)}: the run carries no base sha`,
    );
  if (branch.trim() === "")
    throw new SpecifyResetError(
      `cannot prepare the worktree for issue ${String(issue)}: the run carries no branch — derive it with \`specifyBranch\` before provisioning a tree`,
    );
}

/**
 * lean-refused-tree — the worktree and branch a refused run left, before a fresh run takes their names.
 *
 * A fresh run resets `.worktrees/lean-<issue>` and points the run's branch at a new base. The step refuses a
 * tree that does not descend from that base, and the reset drops whatever commits only that branch held. So
 * the tree is removed here when git says nothing in it can be lost: no uncommitted file, and no commit of
 * its head or of the branch that the old base and every remote-tracking ref lack. Anything else, an answer
 * git did not give included, refuses the start and touches nothing.
 */
import { execp } from "./exec.ts";
import { refusalIsStale } from "./lean-refusal.ts";
import { LeanLockError } from "./lean/lock.ts";
import { specifyBranch, specifyWorktreePath, worktreeExists } from "./lean/specify-tree.ts";
import type { LeanRun } from "./lean/state.ts";
import { NO_HOOKS } from "./lean/submodule-reads.ts";
import { inspectWorktreeForLoss } from "./worktree-loss.ts";

/** A start refused before any step ran: the verb answers it as it answers a held lock (exit 40). */
export class LeanLeftoverError extends LeanLockError {}

/** Does this record give way to a fresh run? Then what it left behind is cleared first, or the start refused. */
export async function startsFresh(
  repoRoot: string,
  run: LeanRun,
  fetchBody: () => Promise<string>,
): Promise<boolean> {
  if (!(await refusalIsStale(run, fetchBody))) return false;
  await clearRefusedTree(repoRoot, run);
  return true;
}

/** Restart always takes the old branch and worktree names, even when the ticket is unchanged. */
export async function clearRestartTree(
  repoRoot: string,
  run: Pick<LeanRun, "issue" | "baseSha" | "branch">,
): Promise<void> {
  await clearRefusedTree(repoRoot, run, true);
}

async function clearRefusedTree(
  repoRoot: string,
  run: Pick<LeanRun, "issue" | "baseSha" | "branch">,
  restart = false,
): Promise<void> {
  const wt = specifyWorktreePath(repoRoot, run.issue);
  const branch = specifyBranch(run.branch, run.issue);
  const git = async (...argv: string[]): Promise<string> =>
    (await execp("git", { argv: [...NO_HOOKS, ...argv], cwd: repoRoot, timeout: 30_000 })).stdout;
  const refuse = (what: string, why: string): never => {
    const cause = restart
      ? `the previous run of issue ${String(run.issue)}, but ${what} ${why}`
      : `the ticket of issue ${String(run.issue)} changed, but ${what} of its refused run ${why}`;
    throw new LeanLeftoverError(
      `${cause}; nothing was touched. Push or remove it, then run again.`,
    );
  };
  const unpushed = async (rev: string, what: string): Promise<void> => {
    const known = run.baseSha === "" ? [] : [run.baseSha];
    const count = await git("rev-list", "--count", rev, "--not", "--remotes", ...known).catch(
      () => "unreadable",
    );
    if (count.trim() !== "0") refuse(what, `holds commits no remote has (${count.trim()})`);
  };
  const tip = `refs/heads/${branch}`;
  const listed = await git("for-each-ref", "--format=%(refname)", tip).catch(() => tip);
  if (listed.trim() === tip) await unpushed(tip, `the branch ${branch}`);
  if (!worktreeExists(wt)) return;
  const tree = `the worktree ${wt}`;
  const found = await inspectWorktreeForLoss(execp, repoRoot, wt, run.baseSha || "HEAD");
  if (found?.notOwnWorktree === true) refuse(tree, "is not a worktree of this repository");
  if (found?.inspectError !== undefined) refuse(tree, "could not be read");
  if ((found?.uncommittedFiles.length ?? 0) > 0) refuse(tree, "holds uncommitted files");
  const at = await git("-C", wt, "rev-parse", "HEAD", "--abbrev-ref", "HEAD").catch(() => "");
  const [head = "", on = ""] = at.trim().split("\n");
  // A detached tree prints `HEAD`, which is where the run's own reset leaves one.
  if (on !== branch && on !== "HEAD") refuse(tree, `is on ${on === "" ? "no readable head" : on}`);
  await unpushed(head, tree);
  // `--force` is for the dependency links and build output the inspection exempts; a locked tree still refuses.
  await git("worktree", "remove", "--force", wt).catch(() => refuse(tree, "could not be removed"));
}

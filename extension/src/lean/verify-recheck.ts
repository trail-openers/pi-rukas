/**
 * lean/verify-recheck — reading the tree again, after the runs touched it.
 *
 * Every verify tier runs as a shell command or a test process INSIDE the worktree, so between the checks that
 * licensed this run and the green it is about to record, a tier may have left bytes uncommitted, rewritten a
 * file it was judged on, committed and moved the head, or taken the tree off its branch. A green decided about the commit at `head` while the tree now sits somewhere else is a verdict about
 * bytes no commit holds, so each licence is read again here.
 *
 * Two kinds of answer come back, and the distinction is the module's whole point. A **red** is a verdict about
 * the work. A **throw** is a machine that could not answer. Blaming a tier for git refusing to reply accuses
 * the wrong party, so those paths throw and never red.
 */
import { porcelain } from "./build-git.ts";
import { type VerifyExec, VerifyInfraError } from "./verify-types.ts";

/** A git read whose failure must not be blamed on the work. */
function unreadable(what: string, err: unknown): VerifyInfraError {
  return new VerifyInfraError(
    `could not re-check ${what}: ${(err as Error)?.message ?? String(err)}`,
  );
}

/**
 * The porcelain state, or a throw. A porcelain that fails is not a clean tree: it is git that would not say,
 * and a step that read that silence as "nothing changed" would certify a tree it never looked at.
 *
 * `when` names the moment inside the refusal; `before: true` makes the message read "the tree before X".
 */
async function porcelainNow(
  exec: VerifyExec,
  wt: string,
  when: string,
  before?: boolean,
): Promise<string> {
  return await porcelain(exec, wt).catch((err: unknown) => {
    throw unreadable(`the tree ${before === true ? "before" : "after"} ${when}`, err);
  });
}

/**
 * THE clean-tree check, for a step that is about to run something.
 * `ci` calls it immediately before its full tier: the gate that ran at the build/verify boundary says nothing
 * about the bytes on disk when a later step starts a command in this same worktree.
 *
 * This is the ONE clean-tree check — it goes through `porcelainNow` above, the same `porcelain` call with
 * `--untracked-files=all` that every other gate in lean uses.
 *
 * A dirty tree is INFRASTRUCTURE and throws: uncommitted bytes are not evidence that the code is wrong.
 */
export async function assertTreeClean(exec: VerifyExec, wt: string, who: string): Promise<void> {
  const dirty = await porcelainNow(exec, wt, who, true);
  if (dirty !== "")
    throw new VerifyInfraError(
      `${who} found the worktree ${wt} dirty — refusing to run on uncommitted bytes: ${dirty.slice(0, 500)}`,
    );
}

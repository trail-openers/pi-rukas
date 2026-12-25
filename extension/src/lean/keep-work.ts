/**
 * lean/keep-work — the direct step's saved work: one commit on a private ref, which no reset of the tree reaches.
 *
 * It is written before the finisher starts, and before a re-entry resets the tree a killed visit left behind.
 * It is put back when the work would otherwise be lost, and dropped when the step has answered, so a ref that
 * exists always belongs to a visit that was cut.
 */
import { realpathSync } from "node:fs";
import type { ExecFn } from "../worktree.ts";
import { SpecifyResetError, gitQuiet } from "./specify-reset.ts";

const refOf = (issue: number): string => `refs/pi-rukas/lean-keep/lean-${String(issue)}`;

/** One git call's output, or `undefined` when git refused. */
async function read(exec: ExecFn, wt: string, argv: string[]): Promise<string | undefined> {
  return (await gitQuiet(exec, wt, argv, { timeout: 60_000 }))?.stdout.trim();
}

/** Is `wt` the top of a git worktree? A plain directory would answer for the repository around it. */
async function isTree(exec: ExecFn, wt: string): Promise<boolean> {
  const top = await read(exec, wt, ["rev-parse", "--show-toplevel"]);
  try {
    return top !== undefined && realpathSync(top) === realpathSync(wt);
  } catch {
    return false;
  }
}

/** Stage everything on the tree and save it on the ref, as a child of `base`. Throws when it could not. */
export async function keepWork(exec: ExecFn, wt: string, issue: number, base: string) {
  const staged = await read(exec, wt, ["add", "-A", "--"]);
  const tree = staged === undefined ? undefined : await read(exec, wt, ["write-tree"]);
  const sha =
    tree === undefined
      ? undefined
      : await read(exec, wt, ["commit-tree", tree, "-p", base, "-m", "lean: unfinished work"]);
  if (!sha || (await read(exec, wt, ["update-ref", refOf(issue), sha])) === undefined)
    throw new SpecifyResetError(`could not save the uncommitted work of ${wt}`);
}

/** Before a re-entry resets `wt`: save what a killed visit left uncommitted there. */
export async function keepInterrupted(exec: ExecFn, wt: string, issue: number, base: string) {
  if (!(await isTree(exec, wt))) return;
  const status = await read(exec, wt, ["status", "--porcelain"]);
  if (status === undefined) throw new SpecifyResetError(`could not read the state of ${wt}`);
  if (status !== "") await keepWork(exec, wt, issue, base);
}

/** Put the saved work back on `branch` at `base`, staged. False when there is none on that base. */
export async function restoreWork(
  exec: ExecFn,
  wt: string,
  issue: number,
  base: string,
  branch: string,
): Promise<boolean> {
  const ref = refOf(issue);
  if ((await read(exec, wt, ["rev-parse", "-q", "--verify", `${ref}^`])) !== base) return false;
  for (const argv of [
    ["checkout", "-q", "-f", "-B", branch, base],
    ["clean", "-fdq"],
    ["read-tree", "--reset", "-u", ref],
  ])
    if ((await read(exec, wt, argv)) === undefined)
      throw new SpecifyResetError(`could not put the saved work back on ${wt} (${ref} holds it)`);
  return true;
}

/** The step has answered: nothing is left to rescue. */
export async function dropWork(exec: ExecFn, wt: string, issue: number): Promise<void> {
  await read(exec, wt, ["update-ref", "-d", refOf(issue)]);
}

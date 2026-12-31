/**
 * lean/keep-work — the direct step's saved work: one private ref per issue, which no reset of the tree reaches.
 *
 * The ref marks an open visit. It is opened at the base when the step starts, holds the first child's work as one
 * commit on the base once the finisher takes over, and is dropped when the step has answered. So a ref found at
 * the start belongs to a visit that never answered: its work is continued. Without one the step starts fresh,
 * whatever a finished run left on the tree.
 */
import type { ExecFn } from "../worktree.ts";
import { changedSet, fields, must } from "./build-git.ts";
import { SpecifyResetError, gitQuiet } from "./specify-reset.ts";

const refOf = (issue: number): string => `refs/pi-rukas/lean-keep/lean-${String(issue)}`;

/** One git call's output, or `undefined` when git refused. */
async function read(exec: ExecFn, wt: string, argv: string[]): Promise<string | undefined> {
  return (await gitQuiet(exec, wt, argv, { timeout: 60_000 }))?.stdout.trim();
}

/** What the ref says about a visit on `base`: `open` with nothing saved, `saved`, or no visit on that base. */
async function visitOf(exec: ExecFn, wt: string, issue: number, base: string) {
  const at = async (rev: string) => read(exec, wt, ["rev-parse", "-q", "--verify", rev]);
  if ((await at(refOf(issue))) === base) return "open";
  return (await at(`${refOf(issue)}^`)) === base ? "saved" : undefined;
}

/** Mark the visit as open, with nothing saved yet. */
export async function openVisit(exec: ExecFn, wt: string, issue: number, base: string) {
  await read(exec, wt, ["update-ref", refOf(issue), base]);
}

/** Stage everything on the tree and save it on the ref, as a child of `base`. Throws when it could not. */
export async function saveWork(exec: ExecFn, wt: string, issue: number, base: string) {
  const staged = await read(exec, wt, ["add", "-A", "--"]);
  const tree = staged === undefined ? undefined : await read(exec, wt, ["write-tree"]);
  const sha =
    tree === undefined
      ? undefined
      : await read(exec, wt, ["commit-tree", tree, "-p", base, "-m", "lean: unfinished work"]);
  if (!sha || (await read(exec, wt, ["update-ref", refOf(issue), sha])) === undefined)
    throw new SpecifyResetError(
      `could not save the unfinished work in ${wt}: \`git add -A\` there says why; repair it, or remove that worktree to start again without it`,
    );
}

/** Is every path of the saved work back at its base state on the tree? Then whoever was cut last lost it.
 * An untracked recreation counts only for the sole saved path: with other saved paths it may be the
 * stray file that must not hide lost source work.
 */
export async function lostWork(exec: ExecFn, wt: string, issue: number, base: string) {
  if ((await visitOf(exec, wt, issue, base)) !== "saved") return false;
  const saved = fields(
    (await read(exec, wt, ["diff", "--no-renames", "--name-only", "-z", base, refOf(issue)])) ?? "",
  );
  const added = fields(
    await must(
      exec,
      wt,
      ["diff", "--no-renames", "--name-only", "--diff-filter=A", "-z", base, refOf(issue)],
      "read the added paths in the saved work",
    ),
  );
  const now = new Set(
    saved.length === 1 && added.length === 1
      ? await changedSet(exec, wt, base)
      : fields(
          await must(
            exec,
            wt,
            ["diff", "--no-renames", "--name-only", "-z", base],
            "read the tracked changes against the head",
          ),
        ),
  );
  return saved.length > 0 && !saved.some((p) => now.has(p));
}

/** Before a re-entry resets `wt`, a tree proven the run's own: save what an unanswered visit left there. */
export async function saveInterrupted(exec: ExecFn, wt: string, issue: number, base: string) {
  if ((await visitOf(exec, wt, issue, base)) === undefined) return;
  if (!(await lostWork(exec, wt, issue, base))) await saveWork(exec, wt, issue, base);
}

/** Put the saved work back on `branch` at `base`, staged. False when there is none on that base. */
export async function restoreWork(
  exec: ExecFn,
  wt: string,
  issue: number,
  base: string,
  branch: string,
): Promise<boolean> {
  if ((await visitOf(exec, wt, issue, base)) !== "saved") return false;
  const ref = refOf(issue);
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
export async function closeVisit(exec: ExecFn, wt: string, issue: number): Promise<void> {
  await read(exec, wt, ["update-ref", "-d", refOf(issue)]);
}

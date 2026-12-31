/**
 * lean/keep-work — the direct step's saved work: one private ref per issue, which no reset of the tree reaches.
 *
 * The ref marks an open visit. It is opened at the base when the step starts, holds the first child's work as one
 * commit on the base once the finisher takes over, and is dropped when the step has answered. So a ref found at
 * the start belongs to a visit that never answered: its work is continued. Without one the step starts fresh,
 * whatever a finished run left on the tree.
 */
import type { ExecFn } from "../worktree.ts";
import { changedSet, fields } from "./build-git.ts";
import { NO_HOOKS, SpecifyResetError, gitQuiet } from "./specify-reset.ts";

const refOf = (issue: number): string => `refs/pi-rukas/lean-keep/lean-${String(issue)}`;

/** One git call's output, or `undefined` when git refused. */
async function read(exec: ExecFn, wt: string, argv: string[]): Promise<string | undefined> {
  return (await gitQuiet(exec, wt, argv, { timeout: 60_000 }))?.stdout.trim();
}

/** A git read that must not be mistaken for an empty answer. */
async function requiredRead(
  exec: ExecFn,
  wt: string,
  argv: string[],
  ref: string,
): Promise<string> {
  const out = await read(exec, wt, argv);
  if (out === undefined)
    throw new SpecifyResetError(`could not put the saved work back on ${wt} (${ref} holds it)`);
  return out;
}

/** The paths changed by the saved commit; an unreadable diff is not an empty saved set. */
async function savedPaths(exec: ExecFn, wt: string, base: string, ref: string): Promise<string[]> {
  const out = await requiredRead(
    exec,
    wt,
    ["diff", "--no-renames", "--name-only", "-z", base, ref],
    ref,
  );
  return fields(out);
}

interface StashState {
  ref: string;
  paths: Set<string>;
  untracked: Set<string>;
}

/** Read the stash ref without confusing a failed probe with an absent stash. */
async function stashRef(exec: ExecFn, wt: string): Promise<string | undefined> {
  try {
    const result = await exec("git", {
      argv: [...NO_HOOKS, "rev-parse", "-q", "--verify", "refs/stash"],
      cwd: wt,
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    });
    return (result.stdout ?? "").trim();
  } catch (err) {
    // rev-parse --verify uses exit 1 for a missing ref; every other failure is unknown.
    if ((err as { code?: unknown }).code === 1) return undefined;
    throw new SpecifyResetError(`could not inspect the stash in ${wt}`);
  }
}

/** The stash made at `base`, when it contains at least one of the saved paths. */
async function stashState(
  exec: ExecFn,
  wt: string,
  base: string,
  saved: readonly string[],
): Promise<StashState | undefined> {
  const ref = await stashRef(exec, wt);
  if (!ref) return undefined;
  const parent = await requiredRead(exec, wt, ["rev-parse", "-q", "--verify", "refs/stash^1"], ref);
  if (parent !== base) return undefined;
  const paths = new Set(
    fields(
      await requiredRead(
        exec,
        wt,
        ["stash", "show", "--include-untracked", "--no-renames", "--name-only", "-z", "refs/stash"],
        ref,
      ),
    ),
  );
  if (!saved.some((p) => paths.has(p))) return undefined;
  const untracked = new Set(
    fields(
      await requiredRead(
        exec,
        wt,
        ["stash", "show", "--only-untracked", "--no-renames", "--name-only", "-z", "refs/stash"],
        ref,
      ),
    ),
  );
  return { ref, paths, untracked };
}

/**
 * Start with the saved tree and overlay current edits to those same paths. Other current files are
 * stray output and are left out. The current tree is captured before the index is replaced, so a
 * further edit, including a deletion, survives while a path lost in a stash comes back from the ref.
 */
async function overlayCurrent(
  exec: ExecFn,
  wt: string,
  base: string,
  ref: string,
  run: (argv: string[]) => Promise<string>,
): Promise<string | undefined> {
  const saved = await savedPaths(exec, wt, base, ref);
  const now = new Set(await changedSet(exec, wt, base));
  // saveWork leaves the saved tree in the index. A reset to base clears it too, so a base-state
  // worktree is only a finisher's revert when it replaced that staged saved entry.
  const indexTree = await run(["write-tree"]);
  await run(["add", "-A", "--"]);
  const currentTree = await run(["write-tree"]);
  const stash = await stashState(exec, wt, base, saved);
  // Without a stash, an unrelated stray can accompany a tree reset to base. Only call an unchanged
  // tracked saved path a finisher's revert when every current path belongs to the saved work.
  const currentOnlySaved = [...now].every((p) => saved.includes(p));
  const entry = (tree: string, p: string) =>
    run(["--literal-pathspecs", "ls-tree", "-z", tree, "--", p]);
  const overlays: { path: string; tree: string }[] = [];
  for (const p of saved) {
    let tree: string | undefined;
    if (now.has(p)) tree = currentTree;
    else if (stash?.paths.has(p))
      // The stash holds edits made before it, including a further edit to a saved file.
      tree = stash.untracked.has(p) ? `${stash.ref}^3` : stash.ref;
    else {
      const currentEntry = await entry(currentTree, p);
      const indexEntry = await entry(indexTree, p);
      const savedEntry = await entry(ref, p);
      const finisherRevert =
        currentOnlySaved && indexEntry === savedEntry && currentEntry !== indexEntry;
      if ((stash !== undefined || finisherRevert) && currentEntry !== "")
        // A tracked file still at base without a stash entry is a finisher's own revert.
        tree = currentTree;
    }
    if (tree !== undefined) overlays.push({ path: p, tree });
  }
  if (overlays.length === 0) return undefined;
  await run(["read-tree", ref]);
  for (const { path: p, tree } of overlays) {
    const currentEntry = await entry(tree, p);
    await run(
      currentEntry === ""
        ? ["--literal-pathspecs", "rm", "-q", "-f", "--ignore-unmatch", "--", p]
        : ["--literal-pathspecs", "checkout", "-q", tree, "--", p],
    );
  }
  return run(["write-tree"]);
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

/** Is any saved path missing from the tree's changes against base? A recreated stray must not hide another missing path. */
export async function lostWork(exec: ExecFn, wt: string, issue: number, base: string) {
  if ((await visitOf(exec, wt, issue, base)) !== "saved") return false;
  const saved = await savedPaths(exec, wt, base, refOf(issue));
  const now = new Set(await changedSet(exec, wt, base));
  return saved.length > 0 && saved.some((p) => !now.has(p));
}

/** Before a re-entry resets `wt`, a tree proven the run's own: save what an unanswered visit left there. */
export async function saveInterrupted(exec: ExecFn, wt: string, issue: number, base: string) {
  if ((await visitOf(exec, wt, issue, base)) === undefined) return;
  if (!(await lostWork(exec, wt, issue, base))) {
    await saveWork(exec, wt, issue, base);
    return;
  }
  // A missing saved path makes lostWork true even when another saved path has a further edit.
  // Merge that edit into the saved ref before the provisioning reset, rather than saving only the
  // current tree (which would discard the missing path) or skipping the save altogether.
  const ref = refOf(issue);
  const run = (argv: string[]) => requiredRead(exec, wt, argv, ref);
  const tree = await overlayCurrent(exec, wt, base, ref, run);
  if (tree === undefined) return;
  const sha = await run(["commit-tree", tree, "-p", base, "-m", "lean: unfinished work"]);
  if (sha === "")
    throw new SpecifyResetError(
      `could not save the unfinished work in ${wt}: git commit-tree failed`,
    );
  await run(["update-ref", ref, sha]);
}

/** Put the saved work back on `branch` at `base`, staged. False when there is none on that base.
 * When `preserveCurrent` is true, current edits to saved paths are kept; unrelated stray files are not.
 */
export async function restoreWork(
  exec: ExecFn,
  wt: string,
  issue: number,
  base: string,
  branch: string,
  preserveCurrent = false,
): Promise<boolean> {
  if ((await visitOf(exec, wt, issue, base)) !== "saved") return false;
  const ref = refOf(issue);
  const run = (argv: string[]) => requiredRead(exec, wt, argv, ref);
  let tree = ref;
  if (preserveCurrent) {
    // Start with the saved tree, then overlay only current edits to those paths. Other current
    // files are stray output and are removed by the clean below. An unreadable overlay throws
    // before the reset, so it cannot reset away the current edits.
    tree = (await overlayCurrent(exec, wt, base, ref, run)) ?? ref;
  }
  for (const argv of [
    ["checkout", "-q", "-f", "-B", branch, base],
    ["clean", "-fdq"],
    ["read-tree", "--reset", "-u", tree],
  ])
    await run(argv);
  return true;
}

/** The step has answered: nothing is left to rescue. */
export async function closeVisit(exec: ExecFn, wt: string, issue: number): Promise<void> {
  await read(exec, wt, ["update-ref", "-d", refOf(issue)]);
}

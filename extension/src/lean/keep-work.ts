/**
 * lean/keep-work — the direct step's saved work: one private ref per issue, which no reset of the tree reaches.
 *
 * The ref marks an open visit. It is opened at the base when the step starts, holds the first child's work as one
 * commit on the base once the finisher takes over, and is dropped when the step has answered. So a ref found at
 * the start belongs to a visit that never answered: its work is continued. Without one the step starts fresh,
 * whatever a finished run left on the tree. A companion mark bounds stash recovery to this visit.
 */
import type { ExecFn } from "../worktree.ts";
import { changedSet, fields } from "./build-git.ts";
import { filterCutRevert, pathDifferences } from "./keep-work-loss.ts";
import { NO_HOOKS, SpecifyResetError, gitQuiet, headIsDescendant } from "./specify-reset.ts";

const refOf = (issue: number): string => `refs/pi-rukas/lean-keep/lean-${String(issue)}`;
/** The stash reflog position at which this saved visit began. */
const stashMarkOf = (issue: number): string => `${refOf(issue)}-stash`;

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
  return fields(
    await requiredRead(exec, wt, ["diff", "--no-renames", "--name-only", "-z", base, ref], ref),
  );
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

/** The stashes made at `base`, oldest first, belonging to this saved visit. */
async function stashRefs(
  exec: ExecFn,
  wt: string,
  base: string,
  savedRef: string,
  includeDescendant = false,
): Promise<string[]> {
  const latest = await stashRef(exec, wt);
  if (!latest) return [];
  const log = await requiredRead(exec, wt, ["log", "-g", "--format=%H", "refs/stash"], latest);
  let refs = [...new Set(log.split("\n").filter((ref) => ref !== ""))];
  const mark = await read(exec, wt, ["rev-parse", "-q", "--verify", `${savedRef}-stash`]);
  if (mark === undefined) {
    // Saved refs from before the mark existed can only safely use the latest stash.
    refs = refs.slice(0, 1);
  } else if (mark !== base) {
    const at = refs.indexOf(mark);
    if (at < 0) throw new SpecifyResetError(`could not inspect the stash in ${wt}`);
    refs = refs.slice(0, at);
  }
  refs.reverse();
  const states: string[] = [];
  for (const ref of refs) {
    const parent = await requiredRead(exec, wt, ["rev-parse", "-q", "--verify", `${ref}^1`], ref);
    let included = parent === base;
    if (!included && includeDescendant) {
      included = await exec("git", {
        argv: [...NO_HOOKS, "merge-base", "--is-ancestor", base, parent],
        cwd: wt,
        timeout: 60_000,
        maxBuffer: 1024 * 1024,
      })
        .then(() => true)
        .catch((err: unknown) => {
          if ((err as { code?: unknown }).code === 1) return false;
          throw new SpecifyResetError(`could not inspect the stash in ${wt}`);
        });
    }
    if (included) states.push(ref);
  }
  return states;
}

/** Whether a commit on HEAD after the stash touched `path`. */
async function stashHasNewerHead(
  exec: ExecFn,
  wt: string,
  stash: string,
  head: string,
  path: string,
): Promise<boolean> {
  const parent = await requiredRead(exec, wt, ["rev-parse", "-q", "--verify", `${stash}^1`], stash);
  if (parent === head) return false;
  const ancestor = await exec("git", {
    argv: [...NO_HOOKS, "merge-base", "--is-ancestor", parent, head],
    cwd: wt,
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  })
    .then(() => true)
    .catch((err: unknown) => {
      if ((err as { code?: unknown }).code === 1) return false;
      throw new SpecifyResetError(`could not inspect the stash in ${wt}`);
    });
  if (!ancestor) return false;
  const count = await requiredRead(
    exec,
    wt,
    ["--literal-pathspecs", "rev-list", "--count", `${parent}..${head}`, "--", path],
    stash,
  );
  return count !== "0";
}

/**
 * Start with the saved tree and overlay finisher edits to those same paths, and the files it moved them to.
 * Other current files are stray output, not evidence that the saved work survived. With `allCurrent`, also
 * merge every current and stashed path so a successful finisher's post-stash work is retained. Stash entries
 * are applied oldest first so an earlier finisher edit is not lost when a later stash does not mention the same path.
 */
async function overlayCurrent(
  exec: ExecFn,
  wt: string,
  base: string,
  ref: string,
  run: (argv: string[]) => Promise<string>,
  allCurrent = false,
  handoverHead?: string,
): Promise<string | undefined> {
  const saved = await savedPaths(exec, wt, base, ref);
  const now = new Set(await changedSet(exec, wt, base));
  const stashes = await stashRefs(exec, wt, base, ref, true);
  const head = await run(["rev-parse", "HEAD"]);
  const headTree = await run(["rev-parse", "HEAD^{tree}"]);
  const indexTree = await run(["write-tree"]);
  await run(["add", "-A", "--"]);
  const currentTree = await run(["write-tree"]);
  const currentOnlySaved = [...now].every((p) => saved.includes(p));
  const entryCache = new Map<string, Map<string, string>>();
  const entry = async (tree: string, p: string): Promise<string> => {
    let entries = entryCache.get(tree);
    if (entries === undefined) {
      const out = await run(["ls-tree", "-r", "-z", tree]);
      entries = new Map(
        out
          .split("\0")
          .filter((record) => record !== "")
          .map((record) => {
            const tab = record.indexOf("\t");
            return [record.slice(tab + 1), record] as const;
          }),
      );
      entryCache.set(tree, entries);
    }
    return entries.get(p) ?? "";
  };

  const applyDesired = async (desired: Map<string, string>): Promise<string | undefined> => {
    const overlays: { path: string; tree: string }[] = [];
    for (const [path, tree] of desired) {
      if ((await entry(tree, path)) !== (await entry(ref, path))) overlays.push({ path, tree });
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
  };

  if (allCurrent) {
    const checkpointReset =
      handoverHead !== undefined &&
      handoverHead !== "" &&
      handoverHead !== base &&
      handoverHead !== head &&
      !(await headIsDescendant(
        exec,
        wt,
        handoverHead,
        () => new SpecifyResetError(`could not inspect the checkpoint in ${wt}`),
      ));
    // A successful finisher may have stashed edits while the first child's
    // checkpoint is already on HEAD. Merge every current and stashed path,
    // rather than looking only for saved paths missing from the base diff.
    const paths = new Set(saved);
    const addDiff = async (from: string, to: string, target: Set<string>): Promise<void> => {
      for (const p of fields(await run(["diff", "--no-renames", "--name-only", "-z", from, to])))
        target.add(p);
    };
    await addDiff(base, headTree, paths);
    await addDiff(headTree, currentTree, paths);
    const stashData: Array<{
      stash: string;
      hasUntracked: boolean;
      paths: Set<string>;
    }> = [];
    for (const stash of stashes) {
      const untrackedRef = await read(exec, wt, ["rev-parse", "-q", "--verify", `${stash}^3`]);
      const hasUntracked = untrackedRef !== undefined && untrackedRef !== "";
      const touchedPaths = new Set<string>();
      const parent = `${stash}^1`;
      await addDiff(parent, stash, touchedPaths);
      await addDiff(parent, `${stash}^2`, touchedPaths);
      if (hasUntracked) {
        for (const p of fields(await run(["ls-tree", "-r", "--name-only", "-z", `${stash}^3`])))
          touchedPaths.add(p);
      }
      for (const p of touchedPaths) paths.add(p);
      stashData.push({ stash, hasUntracked, paths: touchedPaths });
    }
    const desired = new Map<string, string>();
    for (const p of paths) {
      const savedEntry = await entry(ref, p);
      const baseEntry = await entry(base, p);
      const headEntry = await entry(headTree, p);
      const currentEntry = await entry(currentTree, p);
      // A later HEAD on the checkpoint's lineage is newer than the saved ref
      // whenever the current path is clean at that HEAD, even when the finisher
      // deliberately committed a revert to the base bytes. An uncommitted
      // current edit can also beat the checkpoint below.
      let chosenTree =
        head !== base && (headEntry !== baseEntry || currentEntry === headEntry) ? headTree : ref;
      // A reset can move HEAD to a sibling of the checkpoint. Its later commit
      // is then unrelated work, not a newer edit to the checkpointed path.
      if (
        checkpointReset &&
        currentEntry === headEntry &&
        headEntry === baseEntry &&
        savedEntry !== baseEntry
      )
        chosenTree = ref;
      // At the handover HEAD, a clean current path can hide an uncommitted
      // saved edit. Keep the saved bytes unless a newer stash replaces them.
      if (
        handoverHead !== undefined &&
        handoverHead === head &&
        ((currentEntry === headEntry && savedEntry !== headEntry) ||
          (currentEntry === baseEntry && savedEntry !== baseEntry))
      )
        chosenTree = ref;
      // A different current edit is newer, but a revert to BASE is damage to
      // a checkpoint, not a newer concern. Keep the checkpoint in that case.
      if (currentEntry !== headEntry && (headEntry === baseEntry || currentEntry !== baseEntry))
        chosenTree = currentTree;
      if (currentEntry === headEntry) {
        for (const { stash, hasUntracked, paths: touchedPaths } of stashData) {
          if (!touchedPaths.has(p)) continue;
          // A commit on HEAD after this stash and touching this path is newer than the stashed bytes,
          // including when that commit deliberately restored the path to its base bytes.
          if (await stashHasNewerHead(exec, wt, stash, head, p)) {
            chosenTree = headTree;
            continue;
          }
          const parentEntry = await entry(`${stash}^1`, p);
          const indexEntry = await entry(`${stash}^2`, p);
          const mainEntry = await entry(stash, p);
          const untrackedEntry = hasUntracked ? await entry(`${stash}^3`, p) : "";
          const touched =
            mainEntry !== parentEntry ||
            untrackedEntry !== "" ||
            (mainEntry === parentEntry && indexEntry !== parentEntry);
          if (touched)
            chosenTree = mainEntry === "" && untrackedEntry !== "" ? `${stash}^3` : stash;
        }
      }
      if ((await entry(chosenTree, p)) !== savedEntry) desired.set(p, chosenTree);
    }
    return applyDesired(desired);
  }

  // A source tree for each saved path that the finisher changed, including a deletion (an empty entry).
  const desired = new Map<string, string>();
  for (const stash of stashes) {
    const untrackedRef = await read(exec, wt, ["rev-parse", "-q", "--verify", `${stash}^3`]);
    const hasUntracked = untrackedRef !== undefined && untrackedRef !== "";
    for (const p of saved) {
      const parentEntry = await entry(`${stash}^1`, p);
      const indexEntry = await entry(`${stash}^2`, p);
      const mainEntry = await entry(stash, p);
      const untrackedEntry = hasUntracked ? await entry(`${stash}^3`, p) : "";
      const touched =
        mainEntry !== parentEntry ||
        untrackedEntry !== "" ||
        (mainEntry === parentEntry && indexEntry !== parentEntry);
      if (touched) {
        if (await stashHasNewerHead(exec, wt, stash, head, p)) desired.set(p, headTree);
        else desired.set(p, mainEntry === "" && untrackedEntry !== "" ? `${stash}^3` : stash);
      }
    }
  }
  for (const p of saved) {
    if (now.has(p)) {
      // A current edit after a stash is newer; at HEAD, keep the stash recovered above instead.
      const currentEntry = await entry(currentTree, p);
      const headEntry = await entry(headTree, p);
      if (currentEntry !== headEntry || !desired.has(p)) desired.set(p, currentTree);
    } else if (stashes.length === 0 && currentOnlySaved) {
      // saveWork leaves the saved tree in the index. A worktree file returned to base without being
      // staged is a finisher's revert, not evidence that the saved edit survived.
      const indexEntry = await entry(indexTree, p);
      const savedEntry = await entry(ref, p);
      const currentEntry = await entry(currentTree, p);
      if (
        indexEntry === savedEntry &&
        currentEntry !== indexEntry &&
        !(
          handoverHead === head &&
          currentEntry === (await entry(base, p)) &&
          savedEntry !== (await entry(base, p))
        )
      )
        desired.set(p, currentTree);
    }
  }

  // A file that git reads as a saved one renamed or copied is saved work the finisher moved.
  const moves = fields(
    await run(["diff", "-C", "--diff-filter=RC", "--name-status", "-z", ref, currentTree]),
  );
  for (let i = 0; i + 2 < moves.length; i += 3) {
    const [, from = "", to = ""] = moves.slice(i, i + 3);
    if (saved.includes(from)) desired.set(to, currentTree);
  }

  return applyDesired(desired);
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
  await read(exec, wt, ["update-ref", "-d", stashMarkOf(issue)]);
}

/** Every stash that exists now is older than the work being saved, so none of them is laid over it later. */
async function markStash(exec: ExecFn, wt: string, issue: number, base: string): Promise<void> {
  const stash = await stashRef(exec, wt);
  if ((await read(exec, wt, ["update-ref", stashMarkOf(issue), stash || base])) === undefined)
    throw new SpecifyResetError(`could not save the unfinished work in ${wt}`);
}

/** Stage everything on the tree and save it on the ref, as a child of `base`. Throws when it could not. */
export async function saveWork(exec: ExecFn, wt: string, issue: number, base: string) {
  await markStash(exec, wt, issue, base);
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

/**
 * Is saved work gone from the tree? Every path back at the base is a loss. Some of them are one only when
 * this visit stashed something, so a recreated stray does not hide it; without a stash it is the
 * finisher's own edit, such as a file moved to a new path. A checkpoint at handover also makes a
 * partial loss recoverable if the finisher later moves HEAD back to the base.
 */
export async function lostWork(
  exec: ExecFn,
  wt: string,
  issue: number,
  base: string,
  checkpoint = false,
  cutRevert = false,
) {
  if ((await visitOf(exec, wt, issue, base)) !== "saved") return false;
  const ref = refOf(issue);
  const saved = await savedPaths(exec, wt, base, ref);
  if (saved.length === 0) return false;
  const now = new Set(await changedSet(exec, wt, base));
  const head = await read(exec, wt, ["rev-parse", "HEAD"]);
  if (head === undefined) return true;
  const differences = (from: string) =>
    pathDifferences((argv) => requiredRead(exec, wt, argv, ref), from, saved);
  const fromSaved = await differences(ref);
  const fromHead = await differences(head);
  // A path can differ from base and still have lost its saved bytes: the
  // finisher may have restored the older HEAD or base version over it.
  let missingPaths = saved.filter((p) => !now.has(p) || (fromSaved.has(p) && !fromHead.has(p)));
  if (cutRevert && missingPaths.length > 0) {
    const filtered = await filterCutRevert(
      (argv) => read(exec, wt, argv),
      (argv) => requiredRead(exec, wt, argv, ref),
      ref,
      saved,
      missingPaths,
      [...now],
    );
    if (filtered === undefined) return false;
    missingPaths = filtered;
  }
  const missing = missingPaths.length;
  if (missing === 0) return false;
  if (missing === saved.length) return true;
  // A checkpoint at handover, or currently on HEAD, is saved work too. If a
  // directory restore removed only some saved paths, recover the whole saved
  // tree instead of folding the remaining base bytes as though nothing was lost.
  if (checkpoint || (await read(exec, wt, ["rev-parse", "HEAD"])) !== base) return true;
  return (await stashRefs(exec, wt, base, refOf(issue))).length > 0;
}

/** Whether this saved visit has a stash made after handover. */
export async function hasStashedWork(exec: ExecFn, wt: string, issue: number, base: string) {
  if ((await visitOf(exec, wt, issue, base)) !== "saved") return false;
  return (await stashRefs(exec, wt, base, refOf(issue), true)).length > 0;
}

/** Before a re-entry resets `wt`, a tree proven the run's own: save what an unanswered visit left there. */
export async function saveInterrupted(exec: ExecFn, wt: string, issue: number, base: string) {
  if ((await visitOf(exec, wt, issue, base)) === undefined) return;
  if (!(await lostWork(exec, wt, issue, base))) {
    await saveWork(exec, wt, issue, base);
    return;
  }
  // Merge current and stashed finisher edits into the saved ref before provisioning resets the tree.
  const ref = refOf(issue);
  const run = (argv: string[]) => requiredRead(exec, wt, argv, ref);
  const tree = await overlayCurrent(exec, wt, base, ref, run);
  if (tree === undefined) return;
  const sha = await run(["commit-tree", tree, "-p", base, "-m", "lean: unfinished work"]);
  if (sha === "") throw new SpecifyResetError(`could not save the unfinished work in ${wt}`);
  await run(["update-ref", ref, sha]);
  // After the ref: a run that dies in between lays the same stashes over the merged work again.
  await markStash(exec, wt, issue, base);
}

/** Put the saved work back on `branch` at `base`, staged. False when there is none on that base.
 * When `preserveCurrent` is true, current and stashed edits to saved paths are kept, as are the files they were moved to; stray files are not.
 */
export async function restoreWork(
  exec: ExecFn,
  wt: string,
  issue: number,
  base: string,
  branch: string,
  preserveCurrent = false,
  allCurrent = false,
  handoverHead?: string,
): Promise<boolean> {
  if ((await visitOf(exec, wt, issue, base)) !== "saved") return false;
  const ref = refOf(issue);
  const run = (argv: string[]) => requiredRead(exec, wt, argv, ref);
  let tree = ref;
  if (preserveCurrent)
    tree = (await overlayCurrent(exec, wt, base, ref, run, allCurrent, handoverHead)) ?? ref;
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
  await read(exec, wt, ["update-ref", "-d", stashMarkOf(issue)]);
}

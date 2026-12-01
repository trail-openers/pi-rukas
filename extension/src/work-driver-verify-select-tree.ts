/**
 * work-driver-verify-select-tree — which tree a develop selection is read from.
 *
 * `planDevelopVerify` hands the selector one directory, and the selector's whole view of the
 * project is the walk of THAT tree: `listNodes` builds `graph.nodes` from `readdirSync`, so a
 * changed path the read tree does not hold is not a node, and the selector refuses the entire
 * round with `outside-graph:<path>` — the full suite. The touched-path list, by contrast, is
 * built PER WORKTREE (`work-driver-verify-develop.ts` unions each workstream's status read
 * with its committed name-status), so a file a cycle adds in its own worktree is named by the
 * plan and invisible to the tree the plan reads. That mismatch is what makes a change that
 * adds one smoke test run the whole suite.
 *
 * So the answer is to read the tree that holds the file, and never a name out of a tree that
 * does not: the candidate set is the cycle's worktrees plus the checkout, and a changed path
 * is read from whichever candidate's working tree holds it. Existence stays the graph walk's
 * own verdict over the tree that was read, so a touched path NO candidate holds keeps its
 * `outside-graph` fallback — that is a deleted test, and running a file the tree does not have
 * is not a verdict on the diff.
 *
 * Paths are as the develop gate passes them: repo-relative, which is why the `extension/`
 * prefix is stripped here as well as at the selector's own door.
 */

/** The one spelling of the prefix the develop gate's paths carry. */
const EXTENSION_PREFIX = "extension/";

/** Repo-relative → extension-relative. A path outside `extension/` stays as is: the selector treats it as outside the graph, and so does the tree choice below. */
export function extensionRelativeOf(repoRelative: string): string {
  return repoRelative.startsWith(EXTENSION_PREFIX)
    ? repoRelative.slice(EXTENSION_PREFIX.length)
    : repoRelative;
}

/** A candidate tree to read, and the `extension/` directory inside it. */
export interface VerifyTree {
  /** The tree's root, as the cycle names it (`repoRoot`, or a worktree's path). */
  readonly root: string;
  /** The directory handed to the selector: `<root>/extension`. */
  readonly extensionDir: string;
}

/**
 * Group the touched paths by the tree that holds them.
 *
 * One existence read per candidate tree, and each path is assigned to the FIRST candidate
 * listed that holds it — the cycle's worktrees ahead of the checkout, because a worktree's
 * copy of a file is the one the develop round is judging. The values are extension-relative,
 * the spelling the selector takes; the lookup is the same path with the `extension/` prefix
 * back on, which is where the file sits under a tree root.
 *
 * A path no candidate holds keeps its own entry under `fallbackRoot` (the checkout): it must
 * still reach the selector, whose node-membership check is what refuses it and names it.
 * Reading a missing file would be the unsafe direction, so this never invents a tree for a
 * path it cannot find.
 */
export function groupPathsByTree(
  candidates: readonly VerifyTree[],
  changed: readonly string[],
  fallbackRoot: string,
  exists: (file: string) => boolean,
): Map<string, string[]> {
  const rel = changed.map(extensionRelativeOf);
  const holds = (tree: VerifyTree, index: number): boolean =>
    exists(`${tree.root}/${EXTENSION_PREFIX}${rel[index]}`);
  const byTree = new Map<string, string[]>();
  const push = (root: string, path: string) => {
    const bucket = byTree.get(root);
    if (bucket === undefined) byTree.set(root, [path]);
    else bucket.push(path);
  };
  for (const [index, path] of rel.entries()) {
    const holder = candidates.find((tree) => holds(tree, index));
    push(holder?.root ?? fallbackRoot, path);
  }
  return byTree;
}

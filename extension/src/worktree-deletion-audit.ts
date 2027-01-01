/** Durable attribution for deletions in a repository's `.worktrees` subtree. */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { workStateDir } from "./workflow-state.ts";
import { safeResolve } from "./write-fence-path.ts";

export type WorktreeDeletionVerdict = "allowed" | "refused";

export interface WorktreeDeletionEntry {
  /** The main checkout. When omitted it is inferred from the target. */
  repoRoot?: string;
  role: string;
  command: string;
  target: string;
  verdict: WorktreeDeletionVerdict;
}

export function worktreesRoot(repoRoot: string): string {
  return path.join(path.resolve(repoRoot), ".worktrees");
}

export function worktreeDeletionLogFile(repoRoot: string): string {
  return path.join(workStateDir(canonicalRepoRoot(repoRoot)), "worktree-deletions.jsonl");
}

function inside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function real(p: string): string {
  return safeResolve(p) ?? path.resolve(p);
}

function hasWorktreesComponent(absolute: string): boolean {
  const root = path.parse(absolute).root;
  return absolute.slice(root.length).split(path.sep).includes(".worktrees");
}

/** Whether either the lexical or resolved target names a `.worktrees` component. */
export function hasWorktreesPath(target: string): boolean {
  const absolute = path.resolve(target);
  return hasWorktreesComponent(absolute) || hasWorktreesComponent(real(absolute));
}

/** The checkout candidate named lexically by a `.worktrees` path, even without a git marker. */
export function worktreesRepoCandidate(target: string): string | undefined {
  const absolute = path.resolve(target);
  const root = path.parse(absolute).root;
  let ancestor = root;
  for (const segment of absolute.slice(root.length).split(path.sep)) {
    ancestor = path.join(ancestor, segment);
    if (segment === ".worktrees") return path.dirname(ancestor);
  }
  return undefined;
}

/** Find the checkout named by a `.worktrees/<tree>` path before following its git file. */
function repoRootFromWorktreesPath(target: string): string | undefined {
  for (const absolute of [path.resolve(target), real(target)]) {
    const root = path.parse(absolute).root;
    let ancestor = root;
    for (const segment of absolute.slice(root.length).split(path.sep)) {
      ancestor = path.join(ancestor, segment);
      if (segment !== ".worktrees") continue;
      const candidate = path.dirname(ancestor);
      if (hasWorktreeGitMarker(candidate))
        return mainCheckoutFromGitFile(path.join(candidate, ".git")) ?? candidate;
    }
  }
  return undefined;
}

function mainCheckoutFromGitFile(gitFile: string): string | undefined {
  try {
    if (!statSync(gitFile).isFile()) return undefined;
    const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitFile, "utf8"));
    const gitDir =
      match?.[1] === undefined ? undefined : path.resolve(path.dirname(gitFile), match[1].trim());
    if (gitDir === undefined) return undefined;
    const parent = path.dirname(gitDir);
    const common = path.basename(parent) === "worktrees" ? path.dirname(parent) : gitDir;
    return path.basename(common) === ".git" ? path.dirname(common) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Find the main checkout for a target. A linked worktree's `.git` file names its
 * administrative directory; follow that back to the common `.git` directory so
 * the attribution survives removal of the linked tree itself.
 */
export function repoRootForWorktreeTarget(target: string, explicit?: string): string | undefined {
  if (explicit !== undefined && path.isAbsolute(explicit)) return path.resolve(explicit);
  const fromWorktrees = repoRootFromWorktreesPath(target);
  if (fromWorktrees !== undefined) return fromWorktrees;
  const absolute = path.resolve(target);
  let ancestor = absolute;
  for (;;) {
    const gitFile = path.join(ancestor, ".git");
    try {
      if (statSync(gitFile).isDirectory()) return ancestor;
    } catch {
      // Keep walking when this ancestor has no usable .git entry.
    }
    const linked = mainCheckoutFromGitFile(gitFile);
    if (linked !== undefined) return linked;
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  return undefined;
}

/** The linked worktree containing a target, or undefined for the main checkout. */
export function linkedWorktreeRootForTarget(target: string): string | undefined {
  let ancestor = path.resolve(target);
  for (;;) {
    if (hasWorktreeGitMarker(ancestor)) {
      const main = repoRootForWorktreeTarget(ancestor);
      return main !== undefined && real(ancestor) !== real(main) ? real(ancestor) : undefined;
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return undefined;
    ancestor = parent;
  }
}

/** Canonicalise a caller-supplied checkout, including a linked worktree root. */
export function canonicalRepoRoot(repoRoot: string): string {
  if (!hasWorktreeGitMarker(repoRoot)) return path.resolve(repoRoot);
  return repoRootForWorktreeTarget(repoRoot) ?? path.resolve(repoRoot);
}

/** Whether a target is the `.worktrees` directory itself or one of its descendants. */
export function isWorktreeDeletionTarget(target: string, repoRoot?: string): boolean {
  const root =
    repoRoot === undefined ? repoRootForWorktreeTarget(target) : canonicalRepoRoot(repoRoot);
  if (root === undefined) return false;
  const worktrees = worktreesRoot(root);
  const absolute = path.resolve(target);
  return inside(real(absolute), real(worktrees)) || inside(absolute, worktrees);
}

/**
 * Append one JSON line, never reading or copying the deleted bytes. A missing
 * durable record is an error: callers must refuse or abort rather than perform
 * an unattributed deletion.
 */
export function recordWorktreeDeletion(entry: WorktreeDeletionEntry): void {
  const explicitRoot = entry.repoRoot === undefined ? undefined : canonicalRepoRoot(entry.repoRoot);
  const target =
    explicitRoot !== undefined && !path.isAbsolute(entry.target)
      ? path.resolve(explicitRoot, entry.target)
      : path.resolve(entry.target);
  const root = explicitRoot ?? repoRootForWorktreeTarget(target) ?? worktreesRepoCandidate(target);
  if (root === undefined || !isWorktreeDeletionTarget(target, root)) {
    if (hasWorktreesPath(target))
      throw new Error(
        "could not record worktree deletion attribution: the repository root could not be determined",
      );
    return;
  }
  const record = {
    timestamp: new Date().toISOString(),
    role: entry.role,
    command: entry.command,
    target,
    verdict: entry.verdict,
  };
  try {
    const file = worktreeDeletionLogFile(root);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch (err) {
    throw new Error(`could not record worktree deletion attribution: ${(err as Error).message}`);
  }
}

/** Whether a path has a git marker at the path itself (a linked worktree root). */
export function hasWorktreeGitMarker(target: string): boolean {
  return existsSync(path.join(path.resolve(target), ".git"));
}

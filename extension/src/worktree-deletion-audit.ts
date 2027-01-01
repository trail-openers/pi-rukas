/** Durable attribution for deletions in a repository's `.worktrees` subtree. */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { workStateDir } from "./workflow-state.ts";
import { absolutePath, isInside, safeResolve } from "./write-fence-path.ts";

export type WorktreeDeletionVerdict = "allowed" | "refused";

export interface WorktreeDeletionEntry {
  /** The main checkout. When omitted it is inferred from the target's git metadata. */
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
  return path.join(workStateDir(repoRoot), "worktree-deletions.jsonl");
}

function real(p: string): string {
  return safeResolve(p) ?? path.resolve(p);
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Resolve a git administrative directory to the main checkout, not a linked worktree. */
function repoFromGitDir(gitDir: string): string | undefined {
  const absolute = path.resolve(gitDir);
  if (path.basename(absolute) === ".git") return path.dirname(absolute);
  const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
  const at = absolute.lastIndexOf(marker);
  return at < 0 ? undefined : absolute.slice(0, at) || path.sep;
}

/** The main checkout for a conventional candidate, following a linked .git file. */
function conventionalCandidate(candidate: string): string | undefined {
  if (!isDirectory(candidate)) return undefined;
  const gitEntry = path.join(candidate, ".git");
  try {
    const stat = statSync(gitEntry);
    if (stat.isDirectory()) return path.resolve(candidate);
    if (stat.isFile()) {
      const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitEntry, "utf8"));
      const gitDir = match?.[1]?.trim();
      if (gitDir !== undefined && gitDir !== "") {
        const resolved = repoFromGitDir(
          path.isAbsolute(gitDir) ? gitDir : path.join(candidate, gitDir),
        );
        // A separate-git-dir checkout has no standard worktrees admin marker;
        // its own root is still the right state owner in that case.
        return resolved ?? path.resolve(candidate);
      }
    }
  } catch {
    // Fall through to the state-directory marker.
  }
  return existsSync(path.join(candidate, ".pi")) ? path.resolve(candidate) : undefined;
}

/** The conventional `<repo>/.worktrees/...` roots named by a path, nearest first. */
function conventionalRepoRoot(absolute: string): { root?: string; layout: boolean } {
  const parts = absolute.split(path.sep);
  let layout = false;
  for (let i = parts.length - 1; i > 0; i--) {
    if (parts[i] !== ".worktrees") continue;
    layout = true;
    const candidate = parts.slice(0, i).join(path.sep) || path.sep;
    // A parent worktree container is not itself a repository. Require the
    // checkout or its state directory before treating the name as a repo root.
    const root = conventionalCandidate(candidate);
    if (root !== undefined) return { root, layout };
  }
  return { layout };
}

function hasWorktreesLayout(absolute: string): boolean {
  return conventionalRepoRoot(absolute).layout;
}

/** Follow only linked .git FILES; a nested .git DIRECTORY is not a main root. */
function linkedRepoRoot(absolute: string): string | undefined {
  let ancestor = absolute;
  for (;;) {
    try {
      const stat = statSync(path.join(ancestor, ".git"));
      if (stat.isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(path.join(ancestor, ".git"), "utf8"));
        const gitDir = match?.[1]?.trim();
        if (gitDir !== undefined && gitDir !== "") {
          const root = repoFromGitDir(
            path.isAbsolute(gitDir) ? gitDir : path.join(ancestor, gitDir),
          );
          if (root !== undefined) return root;
        }
      }
    } catch {
      // Keep walking when this ancestor has no readable git marker.
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return undefined;
    ancestor = parent;
  }
}

/** Find an ordinary checkout root when no conventional .worktrees layout applies. */
function directoryRepoRoot(absolute: string): string | undefined {
  let ancestor = absolute;
  for (;;) {
    try {
      if (statSync(path.join(ancestor, ".git")).isDirectory()) return ancestor;
    } catch {
      // Keep walking.
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return undefined;
    ancestor = parent;
  }
}

/**
 * The repository whose state directory should receive an attribution line.
 * A linked worktree's `.git` file points into the main checkout's administrative
 * directory; following it keeps the record out of the tree being removed.
 */
export function repoRootForWorktreeTarget(target: string, explicit?: string): string | undefined {
  if (explicit !== undefined && path.isAbsolute(explicit)) return path.resolve(explicit);
  const absolute = absolutePath(target);
  const resolved = safeResolve(absolute);
  let layout = false;
  let conventional: string | undefined;
  for (const candidate of [resolved, absolute]) {
    if (candidate === undefined) continue;
    const result = conventionalRepoRoot(candidate);
    layout ||= result.layout;
    conventional ??= result.root;
  }
  const linked = linkedRepoRoot(resolved ?? path.resolve(absolute));
  // Choose the more specific repository: a nested linked checkout inside a
  // parent .worktrees container wins, while a parent linked checkout must not
  // capture a conventional subtree belonging to a nearer checkout.
  if (linked !== undefined && (conventional === undefined || isInside(linked, conventional)))
    return linked;
  if (conventional !== undefined) return conventional;
  if (linked !== undefined) return linked;
  return layout ? undefined : directoryRepoRoot(resolved ?? path.resolve(absolute));
}

/** Whether a target is the `.worktrees` directory itself or one of its descendants. */
export function isWorktreeDeletionTarget(target: string, repoRoot?: string): boolean {
  const root = repoRootForWorktreeTarget(target, repoRoot);
  if (root === undefined) return false;
  const absolute = absolutePath(target);
  const resolved = safeResolve(absolute);
  const lexical = path.resolve(absolute);
  const worktrees = worktreesRoot(root);
  return (
    (resolved !== undefined && isInside(resolved, real(worktrees))) || isInside(lexical, worktrees)
  );
}

/**
 * Append one JSON line, never reading or copying the deleted bytes. Filesystem
 * failures are deliberately thrown: callers must refuse or abort the deletion
 * instead of performing an unattributed one.
 */
export function recordWorktreeDeletion(entry: WorktreeDeletionEntry): void {
  const absolute = absolutePath(entry.target);
  const resolved = safeResolve(absolute);
  const layout =
    hasWorktreesLayout(absolute) || (resolved !== undefined && hasWorktreesLayout(resolved));
  const repoRoot = repoRootForWorktreeTarget(absolute, entry.repoRoot);
  if (repoRoot === undefined) {
    if (layout)
      throw new Error(
        "could not record worktree deletion attribution: the repository root could not be determined",
      );
    return;
  }
  if (!isWorktreeDeletionTarget(absolute, repoRoot)) return;
  if (resolved === undefined && layout)
    throw new Error(
      "could not record worktree deletion attribution: the target could not be resolved",
    );
  const record = {
    timestamp: new Date().toISOString(),
    role: entry.role,
    command: entry.command,
    target: resolved ?? absolute,
    verdict: entry.verdict,
  };
  try {
    const file = worktreeDeletionLogFile(repoRoot);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch (err) {
    throw new Error(`could not record worktree deletion attribution: ${(err as Error).message}`);
  }
}

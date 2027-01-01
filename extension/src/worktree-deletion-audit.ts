/** Durable attribution for deletions in a repository's `.worktrees` subtree. */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { workStateDir } from "./workflow-state.ts";
import { isInside, safeResolve } from "./write-fence-path.ts";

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

/** Resolve a git administrative directory to the main checkout, not a linked worktree. */
function repoFromGitDir(gitDir: string): string | undefined {
  const absolute = path.resolve(gitDir);
  if (path.basename(absolute) === ".git") return path.dirname(absolute);
  const marker = `${path.sep}.git${path.sep}worktrees${path.sep}`;
  const at = absolute.lastIndexOf(marker);
  return at < 0 ? undefined : absolute.slice(0, at) || path.sep;
}

/**
 * The repository whose state directory should receive an attribution line.
 * A linked worktree's `.git` file points into the main checkout's administrative
 * directory; following it keeps the record out of the tree being removed.
 */
export function repoRootForWorktreeTarget(target: string, explicit?: string): string | undefined {
  if (explicit !== undefined && path.isAbsolute(explicit)) return path.resolve(explicit);
  const absolute = path.resolve(target);
  let ancestor = absolute;
  for (;;) {
    const gitEntry = path.join(ancestor, ".git");
    try {
      const stat = statSync(gitEntry);
      if (stat.isDirectory()) return ancestor;
      if (stat.isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitEntry, "utf8"));
        const gitDir = match?.[1]?.trim();
        if (gitDir !== undefined && gitDir !== "") {
          const resolved = repoFromGitDir(
            path.isAbsolute(gitDir) ? gitDir : path.join(ancestor, gitDir),
          );
          if (resolved !== undefined) return resolved;
        }
      }
    } catch {
      // A missing or unreadable .git entry is not a repository root; keep walking.
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  // A target whose repository was already removed can still be recognised by
  // the conventional layout. Do not invent a root for an unrelated temp path.
  const parts = absolute.split(path.sep);
  for (let i = parts.length - 1; i > 0; i--) {
    if (parts[i] !== ".worktrees") continue;
    const candidate = parts.slice(0, i).join(path.sep) || path.sep;
    if (existsSync(path.join(candidate, ".git"))) return candidate;
  }
  return undefined;
}

/** Whether a target is the `.worktrees` directory itself or one of its descendants. */
export function isWorktreeDeletionTarget(target: string, repoRoot?: string): boolean {
  const root = repoRootForWorktreeTarget(target, repoRoot);
  if (root === undefined) return false;
  const worktrees = worktreesRoot(root);
  const absolute = path.resolve(target);
  return isInside(real(absolute), real(worktrees)) || isInside(absolute, worktrees);
}

/**
 * Append one JSON line, never reading or copying the deleted bytes. Filesystem
 * failures are deliberately thrown: callers must refuse or abort the deletion
 * instead of performing an unattributed one.
 */
export function recordWorktreeDeletion(entry: WorktreeDeletionEntry): void {
  const repoRoot = repoRootForWorktreeTarget(entry.target, entry.repoRoot);
  if (repoRoot === undefined) return;
  if (!isWorktreeDeletionTarget(entry.target, repoRoot)) return;
  const record = {
    timestamp: new Date().toISOString(),
    role: entry.role,
    command: entry.command,
    target: path.resolve(entry.target),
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

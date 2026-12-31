/** Durable attribution for deletions in a repository's `.worktrees` subtree. */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { traceWarn } from "./trace.ts";
import { workStateDir } from "./workflow-state.ts";
import { safeResolve } from "./write-fence-path.ts";

export type WorktreeDeletionVerdict = "allowed" | "refused";

export interface WorktreeDeletionEntry {
  /** The main checkout. When omitted it is inferred from a real repository path. */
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

/** The repository root for a target, without mistaking an outer worktree's `.worktrees` for its own. */
export function repoRootForWorktreeTarget(target: string, explicit?: string): string | undefined {
  if (explicit !== undefined && path.isAbsolute(explicit)) return path.resolve(explicit);
  const absolute = path.resolve(target);
  let ancestor = absolute;
  for (;;) {
    const gitFile = path.join(ancestor, ".git");
    try {
      const stat = statSync(gitFile);
      if (stat.isDirectory()) return ancestor;
      if (stat.isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitFile, "utf8"));
        const gitDir =
          match?.[1] === undefined
            ? undefined
            : path.resolve(path.dirname(gitFile), match[1].trim());
        if (gitDir !== undefined) {
          const parent = path.dirname(gitDir);
          const common = path.basename(parent) === "worktrees" ? path.dirname(parent) : gitDir;
          if (path.basename(common) === ".git") return path.dirname(common);
        }
      }
    } catch {
      // A missing or unreadable .git entry is not a repository root; keep walking.
    }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const parts = absolute.split(path.sep);
  for (let i = parts.length - 1; i > 0; i--) {
    if (parts[i] !== ".worktrees") continue;
    const candidate = parts.slice(0, i).join(path.sep) || path.sep;
    // A linked checkout has a .git file; the main checkout has a .git directory. Checking it
    // avoids attributing a delete of <outer-worktree>/node_modules to the outer .worktrees.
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
  return inside(real(absolute), real(worktrees)) || inside(absolute, worktrees);
}

/**
 * Append one JSON line, never reading or copying the deleted bytes. The state directory is outside
 * child scratch, so removing a lane's worktree cannot erase its own attribution record.
 */
export function recordWorktreeDeletion(entry: WorktreeDeletionEntry): void {
  if (!isWorktreeDeletionTarget(entry.target, entry.repoRoot)) return;
  const repoRoot = repoRootForWorktreeTarget(entry.target, entry.repoRoot);
  if (repoRoot === undefined) return;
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
  } catch {
    // Attribution is best-effort, like the existing write-fence log; the deletion verdict is not
    // changed by a filesystem failure while writing the record.
    traceWarn("worktree-deletion: could not append the attribution record");
  }
}

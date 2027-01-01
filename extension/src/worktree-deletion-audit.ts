/** Durable attribution for deletions affecting a repository's `.worktrees` subtree. */

import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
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
  return path.join(canonicalRepoRoot(repoRoot), ".pi", "work-state", "worktree-deletions.jsonl");
}

/** `child` is `parent` or lies beneath it. */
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

function worktreesRepoCandidates(target: string): string[] {
  const absolute = path.resolve(target);
  const root = path.parse(absolute).root;
  const candidates: string[] = [];
  let ancestor = root;
  for (const segment of absolute.slice(root.length).split(path.sep)) {
    ancestor = path.join(ancestor, segment);
    if (segment === ".worktrees") candidates.unshift(path.dirname(ancestor));
  }
  return candidates;
}

/** The nearest checkout candidate named lexically by a `.worktrees` path. */
export function worktreesRepoCandidate(target: string): string | undefined {
  return worktreesRepoCandidates(target)[0];
}

/** Whether a path itself has a git marker, including an unreadable linked-worktree marker. */
export function hasWorktreeGitMarker(target: string): boolean {
  try {
    statSync(path.join(path.resolve(target), ".git"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a marker identifies a removable linked worktree rather than a stale
 * `.git` marker. A linked worktree has a gitdir whose `gitdir` file points back
 * to this marker; checking both sides keeps an ordinary directory with a stale
 * marker from masking the registered worktree that git would select by basename.
 */
export function hasRegisteredWorktreeGitMarker(target: string, repoRoot?: string): boolean {
  const marker = path.join(path.resolve(target), ".git");
  try {
    const stat = statSync(marker);
    // A main checkout has a .git directory, not the gitfile of a removable
    // linked worktree. Treating one as a direct match would hide a stale
    // directory that git ignores in favour of the conventional worktree.
    if (!stat.isFile()) return false;
    const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(marker, "utf8"));
    const raw = match?.[1]?.trim();
    if (raw === undefined || raw === "") return false;
    const gitDir = path.resolve(path.dirname(marker), raw);
    if (!statSync(gitDir).isDirectory()) return false;
    if (repoRoot !== undefined && canonicalRepoRoot(target) !== canonicalRepoRoot(repoRoot))
      return false;
    const back = readFileSync(path.join(gitDir, "gitdir"), "utf8").trim();
    if (back === "") return false;
    const backPath = path.isAbsolute(back) ? back : path.resolve(gitDir, back);
    const backReal = safeResolve(backPath);
    return backReal !== undefined && backReal === safeResolve(marker);
  } catch {
    return false;
  }
}

/** Follow a linked worktree's `.git` file back to its main checkout. */
function mainCheckoutFromGitFile(gitFile: string): string | undefined {
  try {
    if (!statSync(gitFile).isFile()) return undefined;
    const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitFile, "utf8"));
    const raw = match?.[1]?.trim();
    if (raw === undefined || raw === "") return undefined;
    const gitDir = path.resolve(path.dirname(gitFile), raw);
    const parent = path.dirname(gitDir);
    const common = path.basename(parent) === "worktrees" ? path.dirname(parent) : gitDir;
    return path.basename(common) === ".git" ? path.dirname(common) : undefined;
  } catch {
    return undefined;
  }
}

/** Canonicalise a checkout, including a linked worktree root. */
export function canonicalRepoRoot(repoRoot: string): string {
  const absolute = path.resolve(repoRoot);
  return mainCheckoutFromGitFile(path.join(absolute, ".git")) ?? absolute;
}

/**
 * Find the main checkout for a target. Only git metadata is read; deleted file
 * contents are never opened. A missing or broken marker is left for the guard's
 * fail-closed listing decision rather than treated as an empty repository.
 */
export function repoRootsForWorktreeTarget(target: string, explicit?: string): string[] {
  if (explicit !== undefined && path.isAbsolute(explicit)) return [canonicalRepoRoot(explicit)];
  const candidates = new Set<string>();
  for (const absolute of [path.resolve(target), real(target)]) {
    for (const candidate of worktreesRepoCandidates(absolute)) {
      if (hasWorktreeGitMarker(candidate)) candidates.add(canonicalRepoRoot(candidate));
    }
    let ancestor = absolute;
    for (;;) {
      if (hasWorktreeGitMarker(ancestor)) candidates.add(canonicalRepoRoot(ancestor));
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
  }
  // The outermost checkout is first: its listing can see a nested checkout as
  // a potential foreign tree. The inner listings are retained by the guard so
  // a nested registered worktree cannot mask that outer one.
  return [...candidates].sort((a, b) => a.length - b.length);
}

export function repoRootForWorktreeTarget(target: string, explicit?: string): string | undefined {
  return repoRootsForWorktreeTarget(target, explicit)[0];
}

/** Whether a target is in, or is an ancestor of, a checkout's `.worktrees` directory. */
export function isWorktreeDeletionTarget(target: string, repoRoot?: string): boolean {
  const root =
    repoRoot === undefined
      ? (repoRootForWorktreeTarget(target) ?? worktreesRepoCandidate(target))
      : canonicalRepoRoot(repoRoot);
  if (root === undefined) return false;
  const worktrees = worktreesRoot(root);
  const absolute = path.resolve(target);
  const resolved = real(target);
  return (
    inside(resolved, real(worktrees)) ||
    inside(absolute, worktrees) ||
    inside(worktrees, resolved) ||
    inside(worktrees, absolute)
  );
}

/** Record a generic driver cleanup only for targets in or above a checkout's .worktrees subtree. */
export function recordDriverWorktreeCleanup(
  entry: Omit<WorktreeDeletionEntry, "role" | "verdict">,
): void {
  const explicitRoot = entry.repoRoot === undefined ? undefined : canonicalRepoRoot(entry.repoRoot);
  const target = path.isAbsolute(entry.target)
    ? entry.target
    : path.resolve(explicitRoot ?? process.cwd(), entry.target);
  const root =
    explicitRoot ??
    repoRootForWorktreeTarget(target) ??
    worktreesRepoCandidate(target) ??
    worktreesRepoCandidate(real(target));
  if (root === undefined || !isWorktreeDeletionTarget(target, root)) return;
  recordWorktreeDeletion({ ...entry, repoRoot: root, role: "driver", verdict: "allowed" });
}

/** Best-effort async cleanup: an attribution failure leaves the target in place. */
export async function cleanupDriverWorktree(
  entry: Omit<WorktreeDeletionEntry, "role" | "verdict">,
  remove: () => Promise<void>,
): Promise<void> {
  try {
    recordDriverWorktreeCleanup(entry);
  } catch {
    // The caller's cleanup is best-effort; never delete without the record.
    return;
  }
  await remove();
}

/** Best-effort sync cleanup: an attribution failure leaves the target in place. */
export function cleanupDriverWorktreeSync(
  entry: Omit<WorktreeDeletionEntry, "role" | "verdict">,
  remove: () => void,
): void {
  try {
    recordDriverWorktreeCleanup(entry);
  } catch {
    // The caller's cleanup is best-effort; never delete without the record.
    return;
  }
  remove();
}

/**
 * Append one JSON line, never reading or copying the deleted bytes. An in-scope
 * attribution failure is an error: callers must refuse or abort rather than
 * perform an unattributed deletion.
 */
export function recordWorktreeDeletion(entry: WorktreeDeletionEntry): void {
  const explicitRoot = entry.repoRoot === undefined ? undefined : canonicalRepoRoot(entry.repoRoot);
  const target = path.isAbsolute(entry.target)
    ? entry.target
    : path.resolve(explicitRoot ?? process.cwd(), entry.target);
  const root =
    explicitRoot ??
    repoRootForWorktreeTarget(target) ??
    worktreesRepoCandidate(target) ??
    worktreesRepoCandidate(real(target));
  if (root === undefined) return;
  const inWorktrees = isWorktreeDeletionTarget(target, root);
  const absolute = path.resolve(target);
  const resolved = real(target);
  const gitRoot = path.join(root, ".git");
  const inGitMetadata = inside(absolute, gitRoot) || inside(resolved, real(gitRoot));
  // Attribute driver teardown in .worktrees and plan bases in git metadata.
  // Ordinary checkout files and external throwaway trees must not create state
  // dirt in the checkout being reviewed.
  if (entry.role === "driver" ? !inWorktrees && !inGitMetadata : !inWorktrees) return;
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

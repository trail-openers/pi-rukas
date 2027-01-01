/** Worktree ownership and fail-closed listing for the child deletion hook. */

import { execFile, execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  recordWorktreeDeletion,
  repoRootForWorktreeTarget,
  worktreesRoot,
} from "./worktree-deletion-audit.ts";
import { WORKTREE_LIST_TIMEOUT_MS, listWorktreeStrict } from "./worktree-listing.ts";
import type { ExecFn } from "./worktree.ts";
import { gitEnvFrom } from "./write-fence-deletion-git-config.ts";
import { deletePositions } from "./write-fence-deletion-positions.ts";
import {
  DELETION_LOG_TOKEN,
  OUTSIDE_REASON,
  UNRESOLVED_REASON,
} from "./write-fence-deletion-tokens.ts";
import { absolutePath, isInside, safeResolve } from "./write-fence-path.ts";

export interface DeletionRoots {
  /** The child's working directory: the base for a target the command left relative. */
  cwd: string;
  /** The worktree, scratch dir and per-child temp root, exactly as the env named them. */
  labels: string[];
  /** The same roots as realpaths; an unusable one is absent, never guessed at. */
  allowed: string[];
  /** The main checkout, when the dispatch env names it. */
  repoRoot?: string;
}

export interface DeletionHit {
  token: string;
  reason: string;
}

export interface DeletionContext {
  role?: string;
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
  execFn?: ExecFn;
  /** Test seam for a listing that ignores the executor's own timeout. */
  listingTimeoutMs?: number;
}

export const WORKTREES_PROTECTED_REASON =
  ".worktrees is protected; delete only inside a worktree owned by this child";
export const FOREIGN_WORKTREE_REASON =
  "a registered worktree outside this child's declared roots is not yours to remove";
export const WORKTREE_LIST_UNAVAILABLE_REASON =
  "the registered-worktree listing was unavailable; refusing the deletion fail-closed";

const execFileP = promisify(execFile);
const defaultExec: ExecFn = async (command, opts) => {
  if (command !== "git worktree list --porcelain")
    throw new Error(`unsupported git read: ${command}`);
  const { stdout } = await execFileP("git", ["worktree", "list", "--porcelain"], {
    cwd: opts?.cwd,
    timeout: opts?.timeout,
    maxBuffer: opts?.maxBuffer,
    encoding: "utf8",
  });
  return { stdout };
};

function real(p: string): string {
  return safeResolve(p) ?? path.resolve(p);
}

function isGitCheckout(dir: string): boolean {
  try {
    statSync(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

function isGitDirectory(dir: string): boolean {
  try {
    return statSync(path.join(dir, ".git")).isDirectory();
  } catch {
    return false;
  }
}

function repoRootOf(roots: DeletionRoots, context: DeletionContext): string | undefined {
  const candidate = context.repoRoot ?? roots.repoRoot;
  // An explicitly supplied root remains useful after .git itself is removed:
  // losing that marker must not turn the next .worktrees deletion into a pass.
  if (candidate !== undefined && path.isAbsolute(candidate)) return path.resolve(candidate);
  // Do not infer a repository through a plain cwd's ancestors. A direct
  // checkout is its own root; a linked worktree follows its .git file.
  if (isGitDirectory(roots.cwd)) return path.resolve(roots.cwd);
  if (!isGitCheckout(roots.cwd)) return undefined;
  const inferred = repoRootForWorktreeTarget(roots.cwd);
  return inferred !== undefined && isGitCheckout(inferred) ? inferred : undefined;
}

function repoForTarget(
  target: string,
  baseRepo: string | undefined,
  cwd: string,
): string | undefined {
  // An explicitly registered checkout owns targets inside it, even when a
  // nested .git entry or a parent worktree container suggests another root.
  if (baseRepo !== undefined && isInside(real(target), real(baseRepo))) return baseRepo;
  // Without a registered root, a plain directory must not inherit an ancestor
  // worktree. A conventional .worktrees target is different: its registration
  // can outlive a removed .git marker, so the main checkout still owns it.
  if (baseRepo === undefined && !isGitCheckout(target)) {
    const inferred = repoRootForWorktreeTarget(target);
    if (inferred === undefined || !isGitCheckout(inferred)) return undefined;
    // Do not let a strict ancestor checkout's container turn an ordinary fixture
    // or scratch path into a protected worktree target. A checkout at the cwd
    // itself still owns its .worktrees subtree when its marker is missing.
    if (isInside(cwd, inferred) && real(cwd) !== real(inferred)) return undefined;
    const root = worktreesRoot(inferred);
    const related =
      isInside(real(target), real(root)) ||
      isInside(real(root), real(target)) ||
      isInside(path.resolve(target), path.resolve(root)) ||
      isInside(path.resolve(root), path.resolve(target));
    return related ? inferred : undefined;
  }
  return repoRootForWorktreeTarget(target) ?? baseRepo;
}

function relatedToWorktrees(target: string, repoRoot: string): boolean {
  const root = worktreesRoot(repoRoot);
  const absolute = absolutePath(target);
  return (
    isInside(real(absolute), real(root)) ||
    isInside(real(root), real(absolute)) ||
    isInside(path.resolve(absolute), path.resolve(root)) ||
    isInside(path.resolve(root), path.resolve(absolute))
  );
}

/** A directory literally named .worktrees is protected even without a repo listing. */
function isWorktreesRootName(target: string): boolean {
  const absolute = absolutePath(target);
  return path.basename(absolute) === ".worktrees" || path.basename(real(absolute)) === ".worktrees";
}

/** Only a specific tree owns deletions; a whole checkout is not ownership of its siblings. */
function ownedBySpecificRoot(target: string, roots: DeletionRoots, repoRoot: string): boolean {
  const repo = real(repoRoot);
  const worktrees = real(worktreesRoot(repoRoot));
  const resolved = real(target);
  return roots.allowed.some((root) => {
    const allowed = real(root);
    if (allowed === repo || allowed === worktrees || isInside(repo, allowed)) return false;
    return isInside(resolved, allowed);
  });
}

function protectedHit(
  target: string,
  roots: DeletionRoots,
  repoRoot: string,
): DeletionHit | undefined {
  // Deleting an ancestor would also delete the protected subtree. A directory
  // literally named .worktrees is always protected, including a nested checkout's.
  const absolute = absolutePath(target);
  if (path.basename(absolute) === ".worktrees" || path.basename(real(absolute)) === ".worktrees") {
    return { token: DELETION_LOG_TOKEN, reason: WORKTREES_PROTECTED_REASON };
  }
  if (!relatedToWorktrees(target, repoRoot)) return undefined;
  if (
    isInside(real(target), real(worktreesRoot(repoRoot))) &&
    ownedBySpecificRoot(target, roots, repoRoot)
  )
    return undefined;
  return { token: DELETION_LOG_TOKEN, reason: WORKTREES_PROTECTED_REASON };
}

function judge(abs: string, roots: DeletionRoots, token: string): DeletionHit | undefined {
  const resolved = safeResolve(abs);
  if (resolved === undefined) return { token, reason: UNRESOLVED_REASON };
  if (roots.allowed.some((allowed) => isInside(resolved, allowed))) return undefined;
  return { token, reason: OUTSIDE_REASON };
}

async function withListingTimeout<T>(
  pending: Promise<T>,
  timeoutMs: number,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function listedPaths(list: string): string[] {
  const out: string[] = [];
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const listed = line.slice("worktree ".length).replace(/\r$/, "");
    if (listed !== "") out.push(real(listed));
  }
  return out;
}

function touchesListed(target: string, listed: readonly string[], repoRoot: string): boolean {
  const resolved = real(target);
  const main = real(repoRoot);
  return listed.some(
    (worktree) =>
      worktree !== main && (isInside(resolved, worktree) || isInside(worktree, resolved)),
  );
}

interface AuditTarget {
  target: string;
  repoRoot?: string;
}

/**
 * Judge every position so an allowed own-lane deletion beside a refused foreign
 * one is still attributed. The command is refused when any position is refused.
 */
async function judgeCommand(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
  record: boolean,
): Promise<DeletionHit | undefined> {
  const baseRepo = repoRootOf(roots, context);
  const positions = deletePositions(command, roots.cwd, gitEnvFrom(context.env));
  const audits = new Map<string, AuditTarget>();
  const listings = new Map<string, Promise<string[] | undefined>>();
  let first: DeletionHit | undefined;

  const loadListing = (repoRoot: string): Promise<string[] | undefined> => {
    const previous = listings.get(repoRoot);
    if (previous !== undefined) return previous;
    const pending = (async () => {
      try {
        const list = await withListingTimeout(
          listWorktreeStrict(context.execFn ?? defaultExec, repoRoot),
          context.listingTimeoutMs ?? WORKTREE_LIST_TIMEOUT_MS,
        );
        if (list === undefined) throw new Error("registered-worktree listing timed out");
        const paths = listedPaths(list);
        if (paths.length === 0) throw new Error("git returned an empty worktree listing");
        return paths;
      } catch {
        return undefined;
      }
    })();
    listings.set(repoRoot, pending);
    return pending;
  };
  const addAudit = (target: string, repoRoot?: string): void => {
    const absolute = absolutePath(target);
    const key = safeResolve(absolute) ?? absolute;
    // Keep even an unmapped target here. recordWorktreeDeletion then either
    // writes the row or throws, so a .worktrees deletion cannot be skipped.
    audits.set(key, { target: absolute, repoRoot });
  };

  for (const position of positions) {
    const absolute = absolutePath(position.path ?? roots.cwd);
    const repoRoot = repoForTarget(absolute, baseRepo, roots.cwd);
    if (position.audit !== false) {
      if (position.path === undefined) addAudit(roots.cwd, repoRoot);
      else addAudit(absolute, repoRoot);
    }
    if (position.reason !== "") {
      first ??= { token: position.token, reason: position.reason };
      continue;
    }
    const resolved = safeResolve(absolute);
    if (resolved === undefined) {
      first ??= { token: position.token, reason: UNRESOLVED_REASON };
      continue;
    }
    let hit = judge(absolute, roots, position.token);
    let owned = false;
    let protectedDeletion: DeletionHit | undefined;
    if (repoRoot !== undefined) {
      protectedDeletion = protectedHit(absolute, roots, repoRoot);
      owned = ownedBySpecificRoot(absolute, roots, repoRoot);
      if (baseRepo !== undefined && baseRepo !== repoRoot) {
        protectedDeletion ??= protectedHit(absolute, roots, baseRepo);
      }
      hit = protectedDeletion ?? hit;
      const registered = await loadListing(repoRoot);
      if (registered === undefined) {
        hit = { token: position.token, reason: WORKTREE_LIST_UNAVAILABLE_REASON };
      } else if (
        !owned &&
        touchesListed(absolute, registered, repoRoot) &&
        protectedDeletion === undefined
      ) {
        hit = { token: position.token, reason: FOREIGN_WORKTREE_REASON };
      }
    } else if (isWorktreesRootName(absolute)) {
      hit = { token: position.token, reason: WORKTREES_PROTECTED_REASON };
    }
    first ??= hit;
  }

  if (record) {
    const verdict = first === undefined ? "allowed" : "refused";
    for (const { target, repoRoot } of audits.values())
      recordWorktreeDeletion({
        ...(repoRoot === undefined ? {} : { repoRoot }),
        role: context.role ?? "unknown",
        command,
        target,
        verdict,
      });
  }
  return first;
}

function listedPathsSync(repoRoot: string): string[] | undefined {
  try {
    const list = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: repoRoot,
      timeout: WORKTREE_LIST_TIMEOUT_MS,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const paths = listedPaths(list);
    return paths.length > 0 ? paths : undefined;
  } catch {
    return undefined;
  }
}

/** Synchronous roots/.worktrees judgement for existing callers; the hook uses the async form. */
export function firstDeletionOutside(
  command: string,
  roots: DeletionRoots,
): DeletionHit | undefined {
  const baseRepo = repoRootOf(roots, {});
  for (const position of deletePositions(command, roots.cwd)) {
    const absolute = absolutePath(position.path ?? roots.cwd);
    const repoRoot = repoForTarget(absolute, baseRepo, roots.cwd);
    if (position.reason !== "") return { token: position.token, reason: position.reason };
    const judged = judge(absolute, roots, position.token);
    if (repoRoot !== undefined) {
      const protectedDeletion = protectedHit(absolute, roots, repoRoot);
      if (protectedDeletion !== undefined) return protectedDeletion;
      if (baseRepo !== undefined && baseRepo !== repoRoot) {
        const outer = protectedHit(absolute, roots, baseRepo);
        if (outer !== undefined) return outer;
      }
    } else if (isWorktreesRootName(absolute)) {
      return { token: position.token, reason: WORKTREES_PROTECTED_REASON };
    }
    if (repoRoot !== undefined) {
      const registered = listedPathsSync(repoRoot);
      if (registered === undefined)
        return { token: position.token, reason: WORKTREE_LIST_UNAVAILABLE_REASON };
      if (
        !ownedBySpecificRoot(absolute, roots, repoRoot) &&
        touchesListed(absolute, registered, repoRoot)
      )
        return { token: position.token, reason: FOREIGN_WORKTREE_REASON };
    }
    if (judged !== undefined) return judged;
  }
  return undefined;
}

/** Async judgement used by registerDeletionGuard, including durable attribution. */
export async function judgeDeletionCommand(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
): Promise<DeletionHit | undefined> {
  return judgeCommand(command, roots, context, true);
}

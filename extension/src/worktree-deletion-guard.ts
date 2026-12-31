/** Worktree ownership and fail-closed listing for the child deletion hook. */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  isWorktreeDeletionTarget,
  recordWorktreeDeletion,
  repoRootForWorktreeTarget,
  worktreesRoot,
} from "./worktree-deletion-audit.ts";
import { listWorktreeStrict } from "./worktree-listing.ts";
import type { ExecFn } from "./worktree.ts";
import { deletePositions } from "./write-fence-deletion-positions.ts";
import {
  DELETION_LOG_TOKEN,
  OUTSIDE_REASON,
  UNRESOLVED_REASON,
} from "./write-fence-deletion-tokens.ts";
import { isInside, safeResolve } from "./write-fence-path.ts";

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
  execFn?: ExecFn;
}

export const WORKTREES_PROTECTED_REASON =
  ".worktrees is protected; delete only inside a worktree owned by this child";
export const FOREIGN_WORKTREE_REASON =
  "a registered worktree outside this child's declared roots is not yours to remove";
export const WORKTREE_LIST_UNAVAILABLE_REASON =
  "the registered-worktree listing was unavailable; refusing the deletion fail-closed";

const execFileP = promisify(execFile);

/** The production executor for listWorktreeStrict's one command shape. */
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

function relatedToWorktrees(target: string, repoRoot: string): boolean {
  const root = worktreesRoot(repoRoot);
  return (
    isInside(real(target), real(root)) ||
    isInside(real(root), real(target)) ||
    isInside(path.resolve(target), path.resolve(root)) ||
    isInside(path.resolve(root), path.resolve(target))
  );
}

/** A root is ownership only when it names a specific tree, not the whole checkout or .worktrees. */
function ownedBySpecificRoot(target: string, roots: DeletionRoots, repoRoot: string): boolean {
  const repo = real(repoRoot);
  const worktrees = real(worktreesRoot(repoRoot));
  const resolved = real(target);
  return roots.allowed.some((root) => {
    const allowed = real(root);
    if (allowed === repo || allowed === worktrees) return false;
    return isInside(resolved, allowed);
  });
}

function nearestCheckoutRoot(target: string): string | undefined {
  let ancestor = real(target);
  for (;;) {
    if (existsSync(path.join(ancestor, ".git"))) return ancestor;
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return undefined;
    ancestor = parent;
  }
}

function protectedHit(
  target: string,
  roots: DeletionRoots,
  repoRoot: string,
): DeletionHit | undefined {
  // A linked worktree is physically below the main checkout's .worktrees, but its own files are
  // governed by that worktree and the ownership/listing checks below, not by the main subtree.
  const nearest = nearestCheckoutRoot(target);
  const protectionRoot = nearest !== undefined && nearest !== real(target) ? nearest : repoRoot;
  if (!relatedToWorktrees(target, protectionRoot)) return undefined;
  if (
    isInside(real(target), real(worktreesRoot(protectionRoot))) &&
    ownedBySpecificRoot(target, roots, protectionRoot)
  )
    return undefined;
  return { token: DELETION_LOG_TOKEN, reason: WORKTREES_PROTECTED_REASON };
}

/** The original roots-only judgement, retained for callers of firstDeletionOutside. */
function judge(abs: string, roots: DeletionRoots, token: string): DeletionHit | undefined {
  const resolved = safeResolve(abs);
  if (resolved === undefined) return { token, reason: UNRESOLVED_REASON };
  if (roots.allowed.some((allowed) => isInside(resolved, allowed))) return undefined;
  return { token, reason: OUTSIDE_REASON };
}

function repoRootOf(roots: DeletionRoots, context: DeletionContext): string | undefined {
  const repoRoot = context.repoRoot ?? roots.repoRoot;
  if (repoRoot === undefined || !path.isAbsolute(repoRoot) || !isGitCheckout(repoRoot))
    return undefined;
  return path.resolve(repoRoot);
}

function isGitCheckout(repoRoot: string): boolean {
  return existsSync(path.join(repoRoot, ".git"));
}

function listedPaths(list: string): string[] {
  const out: string[] = [];
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const listed = line.slice("worktree ".length).trim();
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
}

/**
 * Judge every position, rather than stopping at the first refusal, so an allowed own-lane deletion
 * beside a refused foreign one still leaves its own attribution line. The command as a whole is
 * refused when any position is refused, and all of its .worktrees records carry that verdict.
 */
async function judgeCommand(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
  record: boolean,
): Promise<DeletionHit | undefined> {
  let repoRoot = repoRootOf(roots, context) ?? repoRootForWorktreeTarget(roots.cwd);
  const positions = deletePositions(command, roots.cwd);
  const audits = new Map<string, AuditTarget>();
  let first: DeletionHit | undefined;
  let listingState: "unloaded" | "ready" | "unavailable" = "unloaded";
  let listed: string[] = [];
  const loadListing = async (): Promise<string[] | undefined> => {
    if (listingState === "ready") return listed;
    if (listingState === "unavailable") return undefined;
    if (repoRoot === undefined || !isGitCheckout(repoRoot)) {
      listingState = "ready";
      return listed;
    }
    try {
      const list = await listWorktreeStrict(context.execFn ?? defaultExec, repoRoot);
      const paths = listedPaths(list);
      if (paths.length === 0) throw new Error("git returned an empty worktree listing");
      listed = paths;
      listingState = "ready";
      return listed;
    } catch {
      listingState = "unavailable";
      return undefined;
    }
  };

  for (const position of positions) {
    const inferredRoot = repoRootForWorktreeTarget(position.path ?? roots.cwd);
    if (inferredRoot !== undefined && inferredRoot !== repoRoot) {
      repoRoot = inferredRoot;
      listingState = "unloaded";
      listed = [];
    }
    repoRoot ??= repoRootForWorktreeTarget(roots.cwd);
    if (
      position.path === undefined &&
      repoRoot !== undefined &&
      isWorktreeDeletionTarget(roots.cwd, repoRoot)
    ) {
      const target = path.resolve(roots.cwd);
      audits.set(target, { target });
    }
    if (position.reason !== "") {
      first ??= { token: position.token, reason: position.reason };
      // The positions reader normally has no path for an unreadable target. Literal paths are
      // still useful to the audit when a reader supplies one alongside a verdict.
      if (
        position.path !== undefined &&
        repoRoot !== undefined &&
        isWorktreeDeletionTarget(position.path, repoRoot)
      )
        audits.set(path.resolve(position.path), { target: path.resolve(position.path) });
      continue;
    }
    const absolute = position.path ?? "";
    const resolved = safeResolve(absolute);
    if (resolved === undefined) {
      first ??= { token: position.token, reason: UNRESOLVED_REASON };
      if (repoRoot !== undefined) {
        const auditTarget = isWorktreeDeletionTarget(absolute, repoRoot) ? absolute : roots.cwd;
        if (isWorktreeDeletionTarget(auditTarget, repoRoot))
          audits.set(path.resolve(auditTarget), { target: path.resolve(auditTarget) });
      }
      continue;
    }
    let hit = judge(absolute, roots, position.token);
    if (repoRoot !== undefined) hit = protectedHit(absolute, roots, repoRoot) ?? hit;
    const owned = repoRoot !== undefined && ownedBySpecificRoot(absolute, roots, repoRoot);
    if (repoRoot !== undefined && isWorktreeDeletionTarget(absolute, repoRoot))
      audits.set(path.resolve(absolute), { target: path.resolve(absolute) });

    // Every deletion in a git checkout is checked against git's registered trees, including an
    // own-lane removal and one the roots-only rule already refused: an unavailable listing must
    // not be hidden behind a different refusal reason.
    if (repoRoot !== undefined) {
      const registered = await loadListing();
      if (registered === undefined) {
        hit = { token: position.token, reason: WORKTREE_LIST_UNAVAILABLE_REASON };
      } else if (
        !owned &&
        touchesListed(absolute, registered, repoRoot) &&
        protectedHit(absolute, roots, repoRoot) === undefined
      ) {
        hit = { token: position.token, reason: FOREIGN_WORKTREE_REASON };
      }
    }
    first ??= hit;
  }

  if (record && repoRoot !== undefined) {
    const verdict = first === undefined ? "allowed" : "refused";
    for (const { target } of audits.values())
      recordWorktreeDeletion({
        repoRoot: repoRootForWorktreeTarget(target) ?? repoRoot,
        role: context.role ?? "unknown",
        command,
        target,
        verdict,
      });
  }
  return first;
}

/** Synchronous roots/.worktrees judgement for existing callers; the hook uses the async form below. */
export function firstDeletionOutside(
  command: string,
  roots: DeletionRoots,
): DeletionHit | undefined {
  let repoRoot = repoRootOf(roots, {}) ?? repoRootForWorktreeTarget(roots.cwd);
  for (const position of deletePositions(command, roots.cwd)) {
    repoRoot = repoRootForWorktreeTarget(position.path ?? roots.cwd) ?? repoRoot;
    repoRoot ??= repoRootForWorktreeTarget(roots.cwd);
    if (position.reason !== "") return { token: position.token, reason: position.reason };
    const absolute = position.path ?? "";
    const judged = judge(absolute, roots, position.token);
    if (repoRoot !== undefined) {
      const protectedDeletion = protectedHit(absolute, roots, repoRoot);
      if (protectedDeletion !== undefined) return protectedDeletion;
    }
    if (judged !== undefined) return judged;
  }
  return undefined;
}

/** Async judgement used by registerDeletionGuard, including durable .worktrees attribution. */
export async function judgeDeletionCommand(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
): Promise<DeletionHit | undefined> {
  return judgeCommand(command, roots, context, true);
}

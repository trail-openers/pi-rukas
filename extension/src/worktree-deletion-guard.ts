/** Worktree ownership and fail-closed listing for the child deletion hook. */

import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  canonicalRepoRoot,
  hasWorktreeGitMarker,
  isWorktreeDeletionTarget,
  linkedWorktreeRootForTarget,
  recordWorktreeDeletion,
  repoRootForWorktreeTarget,
  worktreesRepoCandidate,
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
  /** The main checkout, or null when the env explicitly names no usable checkout. */
  repoRoot?: string | null;
}

/** A refused delete position: the log's `path` token, and the reason clause. */
export interface DeletionHit {
  token: string;
  reason: string;
}

export interface DeletionContext {
  role?: string;
  repoRoot?: string | null;
  execFn?: ExecFn;
  env?: NodeJS.ProcessEnv;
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

function related(a: string, b: string): boolean {
  return isInside(a, b) || isInside(b, a);
}

function worktreeContainer(target: string, worktrees: string): string | undefined {
  const resolved = real(target);
  const root = real(worktrees);
  if (resolved === root || !isInside(resolved, root)) return undefined;
  const first = path.relative(root, resolved).split(path.sep)[0];
  return first === undefined || first === "" ? undefined : path.join(root, first);
}

function explicitRepo(roots: DeletionRoots, context: DeletionContext): string | undefined {
  const raw = context.repoRoot !== undefined ? context.repoRoot : roots.repoRoot;
  if (raw === undefined || raw === null || !path.isAbsolute(raw) || !hasWorktreeGitMarker(raw))
    return undefined;
  return canonicalRepoRoot(raw);
}

function repoFor(
  target: string,
  roots: DeletionRoots,
  context: DeletionContext,
): string | undefined {
  const lexicalRepo = worktreesRepoCandidate(target);
  if (
    lexicalRepo !== undefined &&
    (lexicalRepo === roots.cwd ||
      roots.allowed.some((allowed) => isInside(lexicalRepo, real(allowed))))
  )
    return canonicalRepoRoot(lexicalRepo);
  const inferred = repoRootForWorktreeTarget(target);
  if (inferred !== undefined) return canonicalRepoRoot(inferred);
  const explicit = explicitRepo(roots, context);
  if (explicit !== undefined) return explicit;
  const fromCwd = repoRootForWorktreeTarget(roots.cwd);
  return fromCwd === undefined ? undefined : canonicalRepoRoot(fromCwd);
}

/** A root grants ownership only when it names a specific tree, not a whole checkout. */
function ownedBySpecificRoot(
  target: string,
  roots: DeletionRoots,
  repoRoot: string,
  container?: string,
): boolean {
  const repo = real(repoRoot);
  const worktrees = real(worktreesRoot(repoRoot));
  const resolved = real(target);
  const lexicalTarget = path.resolve(target);
  return roots.allowed.some((root, index) => {
    const allowed = real(root);
    const lexicalAllowed = path.resolve(roots.labels[index] ?? root);
    if (allowed === repo || allowed === worktrees) return false;
    if (!isInside(resolved, allowed) || !isInside(lexicalTarget, lexicalAllowed)) return false;
    // An ancestor of a worktree is not ownership of that worktree. Compare each
    // path in its own form; a lexical container and a real target are not interchangeable.
    return (
      container === undefined ||
      (isInside(allowed, real(container)) &&
        isInside(lexicalAllowed, path.resolve(container)))
    );
  });
}

function protectedWorktreesHit(
  target: string,
  roots: DeletionRoots,
  repoRoot: string,
): DeletionHit | undefined {
  const worktrees = worktreesRoot(repoRoot);
  const absolute = path.resolve(target);
  const resolved = real(target);
  const lexicalWorktrees = worktrees;
  const realWorktrees = real(worktrees);
  const lexicalInside = isInside(absolute, lexicalWorktrees);
  const realInside = isInside(resolved, realWorktrees);
  if (
    !lexicalInside &&
    !realInside &&
    !related(resolved, realWorktrees) &&
    !related(absolute, lexicalWorktrees)
  )
    return undefined;
  const hit = { token: DELETION_LOG_TOKEN, reason: WORKTREES_PROTECTED_REASON };
  if (
    absolute === lexicalWorktrees ||
    resolved === realWorktrees ||
    (!lexicalInside && !realInside)
  )
    return hit;
  const containerTarget = lexicalInside ? absolute : resolved;
  const containerRoot = lexicalInside ? lexicalWorktrees : realWorktrees;
  const container = worktreeContainer(containerTarget, containerRoot);
  if (container === undefined || !ownedBySpecificRoot(containerTarget, roots, repoRoot, container))
    return hit;
  if (realInside) {
    const realContainer = worktreeContainer(resolved, realWorktrees);
    if (
      realContainer === undefined ||
      !ownedBySpecificRoot(resolved, roots, repoRoot, realContainer)
    )
      return hit;
  }
  return undefined;
}

function judgeRoots(abs: string, roots: DeletionRoots, token: string): DeletionHit | undefined {
  const resolved = safeResolve(abs);
  if (resolved === undefined) return { token, reason: UNRESOLVED_REASON };
  if (roots.allowed.some((allowed) => isInside(resolved, real(allowed)))) return undefined;
  return { token, reason: OUTSIDE_REASON };
}

/** Whether an unresolved declared root contains anything that could be a worktree. */
function rootMayContainWorktree(root: string): boolean {
  try {
    if (hasWorktreeGitMarker(root)) return true;
    return readdirSync(root).some((name) => {
      try {
        return statSync(path.join(root, name)).isDirectory();
      } catch {
        return true;
      }
    });
  } catch {
    return true;
  }
}

/** An unresolved checkout cannot prove that an in-root directory is not a worktree. */
function unresolvedWorktreeHit(target: string, roots: DeletionRoots): DeletionHit | undefined {
  const absolute = path.resolve(target);
  const resolved = real(target);
  const root = roots.allowed.find(
    (allowed) =>
      isInside(resolved, real(allowed)) || isInside(absolute, path.resolve(allowed)),
  );
  if (root === undefined) return undefined;
  const lexicalRoot = path.resolve(root);
  const realRoot = real(root);
  const hit = { token: DELETION_LOG_TOKEN, reason: WORKTREE_LIST_UNAVAILABLE_REASON };
  if (absolute === lexicalRoot || resolved === realRoot)
    return rootMayContainWorktree(root) ? hit : undefined;
  const forms = [
    [absolute, lexicalRoot],
    [resolved, realRoot],
  ] as const;
  for (const [start, boundary] of forms) {
    let current = start;
    for (;;) {
      if (hasWorktreeGitMarker(current)) return hit;
      if (current === boundary) break;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  // A missing .git file leaves no marker to find. An existing directory below
  // the declared root is therefore not safe to call an ordinary subdirectory
  // when no registered-worktree listing can answer.
  for (const [start, boundary] of forms) {
    let current = start;
    while (current !== boundary) {
      try {
        if (statSync(current).isDirectory()) return hit;
      } catch {
        // A missing target is not itself evidence of a registered worktree.
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return undefined;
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

function touchesForeignListed(
  target: string,
  listed: readonly string[],
  roots: DeletionRoots,
  repoRoot: string,
): boolean {
  const resolved = real(target);
  const main = real(repoRoot);
  return listed.some(
    (worktree) =>
      worktree !== main &&
      related(resolved, worktree) &&
      !ownedBySpecificRoot(target, roots, repoRoot, worktree),
  );
}

interface AuditTarget {
  repoRoot: string;
  target: string;
  verdict: "allowed" | "refused";
}

async function loadListing(
  repoRoot: string,
  context: DeletionContext,
  cache: Map<string, Promise<string[] | undefined>>,
): Promise<string[] | undefined> {
  if (!hasWorktreeGitMarker(repoRoot)) return undefined;
  let pending = cache.get(repoRoot);
  if (pending === undefined) {
    pending = (async () => {
      try {
        const list = await listWorktreeStrict(context.execFn ?? defaultExec, repoRoot);
        const paths = listedPaths(list);
        if (paths.length === 0) throw new Error("git returned an empty worktree listing");
        return paths;
      } catch {
        return undefined;
      }
    })();
    cache.set(repoRoot, pending);
  }
  return pending;
}

/**
 * Judge every position, rather than stopping at the first refusal, so an allowed
 * own-lane deletion beside a refused foreign one still leaves its own record.
 */
async function judgeCommand(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
  record: boolean,
): Promise<DeletionHit | undefined> {
  const positions = deletePositions(command, roots.cwd, context.env ?? process.env);
  const audits = new Map<string, AuditTarget>();
  const listings = new Map<string, Promise<string[] | undefined>>();
  let first: DeletionHit | undefined;

  for (const position of positions) {
    const absolute = position.path ?? roots.cwd;
    const repoRoot = repoFor(absolute, roots, context);
    let hit =
      position.reason !== ""
        ? { token: position.token, reason: position.reason }
        : judgeRoots(absolute, roots, position.token);
    if (repoRoot === undefined && hit === undefined)
      hit = unresolvedWorktreeHit(absolute, roots) ?? hit;
    if (repoRoot !== undefined) {
      const protectedHit = protectedWorktreesHit(absolute, roots, repoRoot);
      if (protectedHit !== undefined) hit = { token: position.token, reason: protectedHit.reason };
      const registered = await loadListing(repoRoot, context, listings);
      if (registered === undefined) {
        hit = {
          token: position.token,
          reason: WORKTREE_LIST_UNAVAILABLE_REASON,
        };
      } else if (
        protectedHit === undefined &&
        touchesForeignListed(absolute, registered, roots, repoRoot)
      ) {
        hit = { token: position.token, reason: FOREIGN_WORKTREE_REASON };
      }
    }
    const verdict = hit === undefined ? "allowed" : "refused";
    const auditRepo =
      repoRoot ?? worktreesRepoCandidate(absolute) ?? worktreesRepoCandidate(real(absolute));
    if (auditRepo !== undefined && isWorktreeDeletionTarget(absolute, auditRepo))
      audits.set(`${auditRepo}\0${path.resolve(absolute)}\0${verdict}`, {
        repoRoot: auditRepo,
        target: path.resolve(absolute),
        verdict,
      });
    first ??= hit;
  }

  if (record) {
    try {
      for (const { repoRoot, target, verdict } of audits.values())
        recordWorktreeDeletion({
          repoRoot,
          role: context.role ?? "unknown",
          command,
          target,
          verdict,
        });
    } catch (err) {
      return {
        token: DELETION_LOG_TOKEN,
        reason: `could not record worktree deletion attribution: ${(err as Error).message}`,
      };
    }
  }
  return first;
}

/**
 * The first delete position this child may not take, or undefined when every one
 * lies inside its roots. The asynchronous hook additionally reads the registered
 * worktree listing and writes the durable attribution record.
 */
export function firstDeletionOutside(
  command: string,
  roots: DeletionRoots,
): DeletionHit | undefined {
  const context: DeletionContext = {};
  for (const position of deletePositions(command, roots.cwd, process.env)) {
    const absolute = position.path ?? roots.cwd;
    const repoRoot = repoFor(absolute, roots, context);
    if (position.reason !== "") return { token: position.token, reason: position.reason };
    const hit = judgeRoots(absolute, roots, position.token);
    if (repoRoot === undefined && hit === undefined) {
      const unresolved = unresolvedWorktreeHit(absolute, roots);
      if (unresolved !== undefined) return unresolved;
    }
    if (repoRoot !== undefined) {
      const protectedHit = protectedWorktreesHit(absolute, roots, repoRoot);
      if (protectedHit !== undefined) return { token: position.token, reason: protectedHit.reason };
      const linked = linkedWorktreeRootForTarget(absolute);
      if (linked !== undefined && !ownedBySpecificRoot(absolute, roots, repoRoot, linked))
        return { token: position.token, reason: FOREIGN_WORKTREE_REASON };
    }
    if (hit !== undefined) return hit;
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

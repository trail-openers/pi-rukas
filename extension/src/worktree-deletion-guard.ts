/** Worktree ownership and fail-closed listing for the child deletion hook. */

import { execFile, execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  canonicalRepoRoot,
  hasWorktreeGitMarker,
  isWorktreeDeletionTarget,
  recordWorktreeDeletion,
  repoRootsForWorktreeTarget,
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
  cwd: string;
  labels: string[];
  allowed: string[];
  /** The main checkout, or null when the environment named no usable checkout. */
  repoRoot?: string | null;
}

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

interface ListedWorktree {
  lexical: string;
  real: string;
}

interface AuditTarget {
  repoRoot: string;
  target: string;
  verdict: "allowed" | "refused";
}

function real(p: string): string {
  return safeResolve(p) ?? path.resolve(p);
}

function related(a: string, b: string): boolean {
  return isInside(a, b) || isInside(b, a);
}

function listedPaths(list: string): ListedWorktree[] {
  const out: ListedWorktree[] = [];
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const listed = line.slice("worktree ".length).trim();
    if (listed === "") continue;
    out.push({ lexical: path.resolve(listed), real: real(listed) });
  }
  return out;
}

function explicitRepo(roots: DeletionRoots, context: DeletionContext): string | undefined {
  const raw = context.repoRoot !== undefined ? context.repoRoot : roots.repoRoot;
  if (raw === undefined || raw === null || !path.isAbsolute(raw) || !hasWorktreeGitMarker(raw))
    return undefined;
  return canonicalRepoRoot(raw);
}

function repoRootsFor(
  target: string,
  roots: DeletionRoots,
  context: DeletionContext,
): { roots: string[]; listing: Set<string> } {
  const out = new Set<string>();
  const listing = new Set<string>();
  const add = (root: string | undefined, fromTarget = false): void => {
    if (root === undefined) return;
    const canonical = canonicalRepoRoot(root);
    out.add(canonical);
    if (fromTarget) listing.add(canonical);
  };
  for (const root of repoRootsForWorktreeTarget(target)) add(root, true);
  add(explicitRepo(roots, context));
  for (const root of repoRootsForWorktreeTarget(roots.cwd)) add(root);
  add(worktreesRepoCandidate(target), true);
  add(worktreesRepoCandidate(real(target)), true);
  if (listing.size === 0) for (const root of out) listing.add(root);
  return { roots: [...out], listing };
}

function broadRoot(root: string, repoRoot: string): boolean {
  const repo = real(repoRoot);
  const worktrees = real(worktreesRoot(repoRoot));
  const resolved = real(root);
  const lexical = path.resolve(root);
  return (
    isInside(repo, resolved) ||
    isInside(worktrees, resolved) ||
    isInside(path.resolve(repoRoot), lexical) ||
    isInside(path.resolve(worktreesRoot(repoRoot)), lexical)
  );
}

/** A declared root owns a listed tree only when it is that tree or one of its descendants. */
function ownedBySpecificRoot(
  roots: DeletionRoots,
  repoRoot: string,
  worktree: ListedWorktree,
  form: "lexical" | "real",
): boolean {
  return roots.labels.some((label, index) => {
    const allowed = roots.allowed[index] ?? label;
    if (broadRoot(label, repoRoot) || broadRoot(allowed, repoRoot)) return false;
    const root = form === "lexical" ? path.resolve(label) : real(allowed);
    const listed = form === "lexical" ? worktree.lexical : worktree.real;
    return isInside(root, listed);
  });
}

function protectedWorktreesHit(
  target: string,
  roots: DeletionRoots,
  repoRoot: string,
): DeletionHit | undefined {
  const hit = { token: DELETION_LOG_TOKEN, reason: WORKTREES_PROTECTED_REASON };
  const worktrees = worktreesRoot(repoRoot);
  const forms = [
    { target: path.resolve(target), root: path.resolve(worktrees), kind: "lexical" as const },
    { target: real(target), root: real(worktrees), kind: "real" as const },
  ];
  for (const form of forms) {
    if (!related(form.target, form.root)) continue;
    if (!isInside(form.target, form.root)) return hit;
    if (form.target === form.root) return hit;
    const first = path.relative(form.root, form.target).split(path.sep)[0];
    if (first === undefined || first === "") return hit;
    const container = path.join(form.root, first);
    const listed = { lexical: container, real: real(container) };
    if (!ownedBySpecificRoot(roots, repoRoot, listed, form.kind)) return hit;
  }
  return undefined;
}

function foreignWorktreeHit(
  target: string,
  listed: readonly ListedWorktree[],
  roots: DeletionRoots,
  repoRoot: string,
): DeletionHit | undefined {
  const hit = { token: DELETION_LOG_TOKEN, reason: FOREIGN_WORKTREE_REASON };
  const main = { lexical: path.resolve(repoRoot), real: real(repoRoot) };
  for (const worktree of listed) {
    if (
      (worktree.lexical === main.lexical && worktree.real === main.real) ||
      worktree.real === main.real
    )
      continue;
    const forms = [
      { target: path.resolve(target), listed: worktree.lexical, kind: "lexical" as const },
      { target: real(target), listed: worktree.real, kind: "real" as const },
    ];
    for (const form of forms) {
      if (!related(form.target, form.listed)) continue;
      if (!ownedBySpecificRoot(roots, repoRoot, worktree, form.kind)) return hit;
    }
  }
  return undefined;
}

function judgeRoots(abs: string, roots: DeletionRoots, token: string): DeletionHit | undefined {
  const resolved = safeResolve(abs);
  if (resolved === undefined) return { token, reason: UNRESOLVED_REASON };
  if (roots.allowed.some((allowed) => isInside(resolved, real(allowed)))) return undefined;
  return { token, reason: OUTSIDE_REASON };
}

function needsListing(target: string, repoRoot: string): boolean {
  return (
    isWorktreeDeletionTarget(target, repoRoot) ||
    (hasWorktreeGitMarker(repoRoot) && related(real(target), real(repoRoot)))
  );
}

/** Whether a broad target may contain a checkout whose listing we cannot answer. */
function containsWorktreeCandidate(target: string): boolean {
  try {
    if (!statSync(target).isDirectory()) return false;
  } catch {
    return false;
  }
  let names: string[];
  try {
    names = readdirSync(target);
  } catch {
    return true;
  }
  for (const name of names.slice(0, 200)) {
    const child = path.join(target, name);
    if (hasWorktreeGitMarker(child)) return true;
    try {
      const entries = readdirSync(child);
      if (entries.includes(".git") || entries.includes(".worktrees")) return true;
    } catch {
      // An unreadable child is not evidence of a worktree by itself.
    }
  }
  return false;
}

function unresolvedWorktreeHit(target: string, roots: DeletionRoots): DeletionHit | undefined {
  if (!roots.allowed.some((allowed) => related(real(target), real(allowed)))) return undefined;
  return containsWorktreeCandidate(target)
    ? { token: DELETION_LOG_TOKEN, reason: WORKTREE_LIST_UNAVAILABLE_REASON }
    : undefined;
}

async function loadListing(
  repoRoot: string,
  context: DeletionContext,
  cache: Map<string, Promise<ListedWorktree[] | undefined>>,
): Promise<ListedWorktree[] | undefined> {
  if (!hasWorktreeGitMarker(repoRoot)) return undefined;
  let pending = cache.get(repoRoot);
  if (pending === undefined) {
    pending = (async () => {
      try {
        const list = await listWorktreeStrict(context.execFn ?? defaultExec, repoRoot);
        const paths = listedPaths(list);
        return paths.length === 0 ? undefined : paths;
      } catch {
        return undefined;
      }
    })();
    cache.set(repoRoot, pending);
  }
  return pending;
}

function loadListingSync(
  repoRoot: string,
  cache: Map<string, ListedWorktree[] | undefined>,
): ListedWorktree[] | undefined {
  if (!hasWorktreeGitMarker(repoRoot)) return undefined;
  if (cache.has(repoRoot)) return cache.get(repoRoot);
  let result: ListedWorktree[] | undefined;
  try {
    const list = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: repoRoot,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const paths = listedPaths(list);
    result = paths.length === 0 ? undefined : paths;
  } catch {
    result = undefined;
  }
  cache.set(repoRoot, result);
  return result;
}

function relevantRepoFor(target: string, repoRoots: readonly string[]): string | undefined {
  return repoRoots.find((root) => isWorktreeDeletionTarget(target, root)) ?? repoRoots[0];
}

function auditTarget(
  target: string,
  repoRoot: string | undefined,
  verdict: "allowed" | "refused",
): AuditTarget | undefined {
  const auditRepo =
    repoRoot ?? worktreesRepoCandidate(target) ?? worktreesRepoCandidate(real(target));
  if (auditRepo === undefined || !isWorktreeDeletionTarget(target, auditRepo)) return undefined;
  return { repoRoot: auditRepo, target, verdict };
}

async function judgeCommand(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
  record: boolean,
): Promise<DeletionHit | undefined> {
  const positions = deletePositions(command, roots.cwd, context.env ?? process.env);
  const audits = new Map<string, AuditTarget>();
  const listings = new Map<string, Promise<ListedWorktree[] | undefined>>();
  let first: DeletionHit | undefined;
  for (const position of positions) {
    const absolute = position.path ?? roots.cwd;
    const repoRoots = repoRootsFor(absolute, roots, context);
    let hit =
      position.reason !== ""
        ? { token: position.token, reason: position.reason }
        : judgeRoots(absolute, roots, position.token);
    if (repoRoots.roots.length === 0 && hit === undefined)
      hit = unresolvedWorktreeHit(absolute, roots) ?? hit;
    for (const repoRoot of repoRoots.roots) {
      const protectedHit = protectedWorktreesHit(absolute, roots, repoRoot);
      if (protectedHit !== undefined) hit ??= protectedHit;
      if (repoRoots.listing.has(repoRoot) || needsListing(absolute, repoRoot)) {
        const registered = await loadListing(repoRoot, context, listings);
        if (registered === undefined)
          hit = { token: position.token, reason: WORKTREE_LIST_UNAVAILABLE_REASON };
        else if (protectedHit === undefined) {
          const foreign = foreignWorktreeHit(absolute, registered, roots, repoRoot);
          if (foreign !== undefined) hit ??= foreign;
        }
      }
    }
    const verdict = hit === undefined ? "allowed" : "refused";
    const audit = auditTarget(absolute, relevantRepoFor(absolute, repoRoots.roots), verdict);
    if (audit !== undefined) audits.set(`${audit.repoRoot}\0${audit.target}\0${verdict}`, audit);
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
    } catch {
      return {
        token: DELETION_LOG_TOKEN,
        reason: "could not record worktree deletion attribution",
      };
    }
  }
  return first;
}

function judgeCommandSync(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
): DeletionHit | undefined {
  const positions = deletePositions(command, roots.cwd, context.env ?? process.env);
  const listings = new Map<string, ListedWorktree[] | undefined>();
  for (const position of positions) {
    const absolute = position.path ?? roots.cwd;
    const repoRoots = repoRootsFor(absolute, roots, context);
    let hit =
      position.reason !== ""
        ? { token: position.token, reason: position.reason }
        : judgeRoots(absolute, roots, position.token);
    if (repoRoots.roots.length === 0 && hit === undefined)
      hit = unresolvedWorktreeHit(absolute, roots) ?? hit;
    for (const repoRoot of repoRoots.roots) {
      const protectedHit = protectedWorktreesHit(absolute, roots, repoRoot);
      if (protectedHit !== undefined) hit ??= protectedHit;
      if (repoRoots.listing.has(repoRoot) || needsListing(absolute, repoRoot)) {
        const registered = loadListingSync(repoRoot, listings);
        if (registered === undefined)
          hit = { token: position.token, reason: WORKTREE_LIST_UNAVAILABLE_REASON };
        else if (protectedHit === undefined) {
          const foreign = foreignWorktreeHit(absolute, registered, roots, repoRoot);
          if (foreign !== undefined) hit ??= foreign;
        }
      }
    }
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** Synchronous judgement retained for existing callers and tests. */
export function firstDeletionOutside(
  command: string,
  roots: DeletionRoots,
): DeletionHit | undefined {
  return judgeCommandSync(command, roots, {});
}

/** Async judgement used by the registered hook, including durable attribution. */
export function judgeDeletionCommand(
  command: string,
  roots: DeletionRoots,
  context: DeletionContext,
): Promise<DeletionHit | undefined> {
  return judgeCommand(command, roots, context, true);
}

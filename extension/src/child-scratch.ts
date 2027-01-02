/**
 * The private scratch directory handed to a spawned or resumed child.
 *
 * It lives below the child's own 0700 per-spawn temp directory, so allocation is
 * unique per dispatch and the caller's cleanup owns the whole tree. The variable
 * is harness-set only; it is not an operator configuration knob.
 */

import { chmodSync, existsSync, lstatSync, mkdirSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CHILD_SCRATCH_ENV } from "./child-scratch-env.ts";
import { isConfinedRole } from "./reviewer-scratch-home.ts";
import { trace, traceWarn } from "./trace.ts";
import { homeDir, isInside, safeResolve } from "./write-fence-path.ts";

export { CHILD_SCRATCH_ENV };

/** The directory's name below the per-spawn temp root. */
export const CHILD_SCRATCH_DIR = "scratch";

/** The scratch path for one per-spawn temp root. */
export function childScratchDir(childTmp: string): string {
  return path.join(childTmp, CHILD_SCRATCH_DIR);
}

/** Whether the spawn layer allocates its private scratch for this role. */
export function allocatesChildScratch(role: string | undefined): boolean {
  // Developer and proof-reviewer seats need a private directory too: their
  // existing cycle scratch is shared by the run, not private to this dispatch.
  // Ops keeps its established write-fence scratch contract.
  return role === "developer" || isConfinedRole(role);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Choose the root for a new spawn's private tree. A nested child inherits its
 * parent's per-spawn TMPDIR; allocating there would let the parent's recursive
 * cleanup remove this dispatch's tree. Top-level spawns keep the requested
 * root, including a redirected one below HOME.
 */
export function spawnTempRoot(requestedRoot: string = os.tmpdir()): string {
  const inherited = inheritedSpawnRoot();
  if (inherited === undefined) return requestedRoot;
  const requested = safeResolve(requestedRoot);
  if (
    requested !== undefined &&
    requested !== path.parse(requested).root &&
    !isInside(requested, inherited) &&
    !removesHome(requested)
  )
    return requestedRoot;
  for (const candidate of ["/tmp", "/private/tmp", "/var/tmp"]) {
    try {
      if (!statSync(candidate).isDirectory()) continue;
    } catch {
      continue;
    }
    const resolved = safeResolve(candidate);
    if (
      resolved === undefined ||
      resolved === path.parse(resolved).root ||
      isInside(resolved, inherited) ||
      removesHome(resolved)
    )
      continue;
    return candidate;
  }
  throw new Error("child-scratch: no temporary root outside the inherited per-spawn tree");
}

/** The inherited per-spawn root in the exact shape childTempEnv creates. */
function inheritedSpawnRoot(): string | undefined {
  const childTmp =
    process.env.PI_ENSEMBLE_CHILD_TMP === undefined
      ? undefined
      : safeResolve(process.env.PI_ENSEMBLE_CHILD_TMP);
  if (childTmp === undefined) return undefined;
  if (process.env.TMPDIR !== undefined && safeResolve(process.env.TMPDIR) !== childTmp)
    return undefined;
  return childTmp;
}

function removesHome(tmp: string): boolean {
  return [homeDir(), os.homedir()].some((home) => {
    const resolved = safeResolve(home);
    return resolved === undefined || isInside(resolved, tmp);
  });
}

/** Create and name the scratch directory for a role that receives one. */
export function childScratchEnv(role: string, childTmp: string): Record<string, string> {
  if (!allocatesChildScratch(role)) return {};
  const dir = childScratchDir(childTmp);
  try {
    if (!path.isAbsolute(childTmp) || path.resolve(childTmp) === path.parse(childTmp).root) {
      throw new Error(`per-spawn temp directory must be absolute and non-root: ${childTmp}`);
    }
    const resolvedTmp = safeResolve(childTmp);
    if (
      resolvedTmp === undefined ||
      resolvedTmp === path.parse(resolvedTmp).root ||
      removesHome(resolvedTmp)
    ) {
      throw new Error(`per-spawn temp directory resolves to a protected root: ${childTmp}`);
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`not a private directory: ${dir}`);
    }
    const resolvedDir = safeResolve(dir);
    if (resolvedDir === undefined || !isInside(resolvedDir, resolvedTmp)) {
      throw new Error(`scratch escapes its per-spawn directory: ${dir}`);
    }
    chmodSync(dir, 0o700);
  } catch (err) {
    // A path that is not a directory is not a sanctioned root: starting the
    // child would make the brief and both guards disagree about its access.
    throw new Error(`child-scratch: could not create ${dir}: ${errorMessage(err)}`);
  }
  return { [CHILD_SCRATCH_ENV]: dir };
}

/**
 * Refuse a per-spawn root that overlaps a protected checkout or the child's
 * tree, or whose cleanup could remove the operator's home. A fresh private
 * directory below HOME is allowed: redirected TMPDIR roots are a supported
 * host shape. The caller supplies the original reviewed cwd and fenced/session
 * worktree roots.
 */
export function assertChildScratchLocation(
  childTmp: string,
  cwd: string,
  protectedRoots: readonly (string | undefined)[] = [],
): void {
  if (!path.isAbsolute(childTmp) || path.resolve(childTmp) === path.parse(childTmp).root) {
    throw new Error(
      `child-scratch: per-spawn temp directory is not private and absolute: ${childTmp}`,
    );
  }
  const tmp = safeResolve(childTmp);
  // A home that is itself a repository (dotfiles) is no review checkout: everything of this user lies in it.
  const homes = [homeDir(), os.homedir()].map(safeResolve);
  const inClone = (dir: string): boolean => {
    let current = path.isAbsolute(dir) ? dir : path.resolve(dir);
    for (;;) {
      if (!homes.includes(current) && existsSync(path.join(current, ".git"))) return true;
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  };
  const processCwd = process.cwd();
  const roots = [
    cwd,
    ...protectedRoots,
    ...(processCwd === path.parse(processCwd).root ? [] : [processCwd]),
  ];
  const overlaps = (other: string | undefined): boolean => {
    if (other === undefined) return false;
    const resolved = safeResolve(other);
    if (resolved === undefined) return true;
    return tmp !== undefined && (isInside(tmp, resolved) || isInside(resolved, tmp));
  };
  if (
    tmp === undefined ||
    tmp === path.parse(tmp).root ||
    inClone(tmp) ||
    roots.some(overlaps) ||
    removesHome(tmp)
  ) {
    throw new Error(
      `child-scratch: per-spawn temp directory ${childTmp} overlaps a protected tree or home`,
    );
  }
}

/** Allocate and validate scratch for a child whose spawn owns a temp root. */
export function childScratchEnvForLocation(
  role: string,
  childTmp: string,
  cwd: string,
  protectedRoots: readonly (string | undefined)[] = [],
): Record<string, string> {
  if (!allocatesChildScratch(role)) return {};
  assertChildScratchLocation(childTmp, cwd, protectedRoots);
  return childScratchEnv(role, childTmp);
}

/** The kickoff-brief note that tells the child where its scratch belongs. */
export function childScratchHint(env: NodeJS.ProcessEnv = {}): string {
  const dir = env[CHILD_SCRATCH_ENV];
  if (dir === undefined || dir === "") return "";
  return `[scratch: ${CHILD_SCRATCH_ENV}=${dir}. Use the literal path printed here for probe files and other scratch; it is outside the review tree and the harness removes it when this child ends.]\n\n`;
}

export type RemoveDir = (
  dir: string,
  options: { recursive: boolean; force: boolean },
) => Promise<void>;

async function removeOne(dir: string, rm: RemoveDir, label: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
    if (existsSync(dir)) {
      traceWarn(`${label}: could not remove ${dir}: directory still exists`);
    }
  } catch (err) {
    // Cleanup must not replace the child's result or its original error.
    traceWarn(`${label}: could not remove ${dir}: ${errorMessage(err)}`);
  }
}

/** Remove one spawn's scratch and then its per-spawn directory, reporting every failure. */
export async function removeSpawnTempDir(
  childTmp: string,
  role: string,
  rm: RemoveDir = fs.rm,
): Promise<void> {
  if (allocatesChildScratch(role)) {
    await removeOne(childScratchDir(childTmp), rm, "child-scratch");
  }
  await removeOne(childTmp, rm, "spawn cleanup");
}

type SpawnPermissionCleanup = {
  broker?: { stop(): void };
  stopForgeBroker(): void;
};

/** Stop the per-spawn brokers and remove its prompt/scratch tree without masking the child result. */
export async function cleanupSpawn(
  childTmp: string,
  role: string,
  permissions?: SpawnPermissionCleanup,
  reapChild?: () => Promise<unknown>,
  rm?: RemoveDir,
): Promise<void> {
  try {
    await reapChild?.();
  } catch (err) {
    traceWarn(
      `spawn[${role}]: child cleanup failed for ${childScratchDir(childTmp)}: ${errorMessage(err)}; removing scratch anyway`,
    );
  }
  try {
    permissions?.broker?.stop();
  } catch (err) {
    trace(`spawn[${role}]: broker stop failed: ${errorMessage(err)}`);
  }
  try {
    permissions?.stopForgeBroker();
  } catch (err) {
    trace(`spawn[${role}]: forge broker stop failed: ${errorMessage(err)}`);
  }
  await removeSpawnTempDir(childTmp, role, rm);
}

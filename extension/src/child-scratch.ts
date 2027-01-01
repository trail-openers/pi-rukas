/**
 * The private scratch directory handed to a spawned child by the spawn layer.
 *
 * It lives below the spawn's own 0700 per-spawn directory, so allocation is
 * unique per dispatch and the spawn's existing cleanup owns the whole tree.
 * The variable is harness-set only; it is not an operator configuration knob.
 */

import { existsSync, mkdirSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isConfinedRole } from "./reviewer-scratch-home.ts";
import { trace, traceWarn } from "./trace.ts";
import { homeDir, isInside, safeResolve } from "./write-fence-path.ts";

/** The child-only name of the sanctioned scratch directory. */
export const CHILD_SCRATCH_ENV = "PI_ENSEMBLE_CHILD_SCRATCH";

/** The directory's name below the per-spawn temp root. */
export const CHILD_SCRATCH_DIR = "scratch";

/** The scratch path for one per-spawn temp root. */
export function childScratchDir(childTmp: string): string {
  return path.join(childTmp, CHILD_SCRATCH_DIR);
}

/** Whether the spawn layer allocates its private scratch for this role. */
export function allocatesChildScratch(role: string | undefined): boolean {
  // The lean proof reviewer is a developer-role child, so the role must include
  // developer as well as the read-only reviewer roles.
  return role === "developer" || isConfinedRole(role);
}

/**
 * Create and name the scratch directory for a role that receives one. Ops and
 * other roles keep their existing write-fence scratch contract.
 */
export function childScratchEnv(role: string, childTmp: string): Record<string, string> {
  if (!allocatesChildScratch(role)) return {};
  const dir = childScratchDir(childTmp);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (err) {
    // A path that is not a directory is not a sanctioned root: starting the
    // child would make the brief and both guards disagree about its access.
    throw new Error(`child-scratch: could not create ${dir}: ${errorMessage(err)}`);
  }
  return { [CHILD_SCRATCH_ENV]: dir };
}

/**
 * Refuse a per-spawn root that contains, or is contained by, any protected
 * checkout, the child's tree, the current checkout, or the operator's home.
 * The caller supplies the original reviewed cwd and any fenced/session roots;
 * the live HOME matters because the child-side fence resolves `~` from it.
 * `clonesOnly` limits caller-supplied roots to real checkouts for roles whose
 * existing write fence already protects arbitrary directories.
 */
export function assertChildScratchLocation(
  childTmp: string,
  cwd: string,
  protectedRoots: readonly (string | undefined)[] = [],
  clonesOnly = false,
): void {
  const tmp = safeResolve(childTmp);
  const inClone = (dir: string): boolean => {
    for (let current = dir; ; current = path.dirname(current)) {
      if (existsSync(path.join(current, ".git"))) return true;
      const parent = path.dirname(current);
      if (parent === current) return false;
    }
  };
  const harnessCwd = process.cwd();
  const harnessCwdIsVolumeRoot = path.parse(harnessCwd).root === harnessCwd;
  // A filesystem root is not a checkout or an operator directory. In
  // particular, a harness started from `/` must not make every possible temp
  // directory overlap a protected tree. Keep an explicit child cwd protected,
  // but ignore the harness cwd when it supplied that root through the fallback
  // session repo root as well.
  const roots = [
    cwd,
    ...protectedRoots.filter(
      (root) => root === undefined || !harnessCwdIsVolumeRoot || root !== harnessCwd,
    ),
    ...(harnessCwdIsVolumeRoot ? [] : [harnessCwd]),
    homeDir(),
    os.homedir(),
  ];
  // Developer children already have a write fence. Their extra location check
  // protects real checkouts and homes without treating every caller-supplied
  // directory as a protected tree.
  const checkedRoots = clonesOnly
    ? roots.filter(
        (root) =>
          root !== undefined &&
          ((!harnessCwdIsVolumeRoot && root === harnessCwd) ||
            root === homeDir() ||
            root === os.homedir() ||
            inClone(root)),
      )
    : roots;
  const overlaps = (other: string | undefined): boolean => {
    const resolved = other === undefined ? undefined : safeResolve(other);
    return (
      tmp !== undefined &&
      resolved !== undefined &&
      (isInside(tmp, resolved) || isInside(resolved, tmp))
    );
  };
  if ((tmp !== undefined && inClone(tmp)) || checkedRoots.some(overlaps))
    throw new Error(
      `child-scratch: per-spawn temp directory ${childTmp} overlaps a protected tree or home`,
    );
}

/** The kickoff-brief note that tells the child where its scratch belongs. */
export function childScratchHint(env: NodeJS.ProcessEnv): string {
  const dir = env[CHILD_SCRATCH_ENV];
  if (dir === undefined || dir === "") return "";
  return `[scratch: ${CHILD_SCRATCH_ENV}=${dir}. Use this private directory for probe files and other scratch; it is outside the review tree and the harness removes it when this child ends.]\n\n`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type RemoveDir = (dir: string, options: { recursive: boolean; force: boolean }) => Promise<void>;

async function removeOne(dir: string, rm: RemoveDir, label: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch (err) {
    // Cleanup must not replace the child's result or its original error.
    traceWarn(`${label}: could not remove ${dir}: ${errorMessage(err)}`);
  }
}

/**
 * Remove one spawn's scratch and then its per-spawn directory. Both operations
 * are best-effort, but every failure is traced with its path and cause.
 * `rm` is injectable for the offline failure-path test.
 */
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

/**
 * Stop the per-spawn brokers and remove its prompt/scratch tree. Neither
 * teardown step can replace the child's result or original error; a leftover
 * socket or directory is reported with its path and cause.
 */
export async function cleanupSpawn(
  childTmp: string,
  role: string,
  permissions?: SpawnPermissionCleanup,
  reapChild?: () => Promise<void>,
): Promise<void> {
  try {
    await reapChild?.();
  } catch (err) {
    traceWarn(`spawn[${role}]: child cleanup failed: ${errorMessage(err)}`);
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
  await removeSpawnTempDir(childTmp, role);
}

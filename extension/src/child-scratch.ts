/**
 * The private scratch directory handed to a confined child by the spawn layer.
 *
 * It lives below the spawn's own 0700 per-spawn directory, so allocation is
 * unique per dispatch and the spawn's existing cleanup owns the whole tree.
 * The variable is harness-set only; it is not an operator configuration knob.
 */

import { mkdirSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isConfinedRole } from "./reviewer-scratch-home.ts";
import { trace, traceWarn } from "./trace.ts";
import { isInside, safeResolve } from "./write-fence-path.ts";

/** The child-only name of the sanctioned scratch directory. */
export const CHILD_SCRATCH_ENV = "PI_ENSEMBLE_CHILD_SCRATCH";

/** The directory's name below the per-spawn temp root. */
export const CHILD_SCRATCH_DIR = "scratch";

/** The scratch path for one per-spawn temp root. */
export function childScratchDir(childTmp: string): string {
  return path.join(childTmp, CHILD_SCRATCH_DIR);
}

/**
 * Create and name the scratch directory for a confined role. Other roles keep
 * their existing write-fence scratch contract and receive no new root.
 */
export function childScratchEnv(role: string, childTmp: string): Record<string, string> {
  if (!isConfinedRole(role)) return {};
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
 * Refuse a per-spawn root that contains, or is contained by, the child's tree
 * or the operator's home. The temp root itself is a writable guard root, so
 * ancestry in either direction would cross the intended boundary.
 */
export function assertChildScratchLocation(childTmp: string, cwd: string): void {
  const tmp = safeResolve(childTmp);
  const tree = safeResolve(cwd);
  const home = safeResolve(os.homedir());
  const overlaps = (other: string | undefined): boolean =>
    tmp !== undefined && other !== undefined && (isInside(tmp, other) || isInside(other, tmp));
  if (overlaps(tree) || overlaps(home))
    throw new Error(
      `child-scratch: per-spawn temp directory ${childTmp} overlaps the review tree or home`,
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
  if (isConfinedRole(role)) {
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
): Promise<void> {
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

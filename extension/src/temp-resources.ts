/**
 * The temp filesystem a reviewer tree will be allocated on.
 *
 * `statfs` supplies capacity, while the mount table is needed to distinguish
 * tmpfs from disk-backed storage: tmpfs pages consume the same memory as the
 * compilers, so its capacity must not be added to the host's memory budget.
 */

import { readFileSync, realpathSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type TempFilesystem = "tmpfs" | "other" | "unknown";

export interface TempResources {
  /** Bytes available to an unprivileged process for new files. */
  freeBytes: number;
  /** Total bytes the filesystem can hold. */
  totalBytes: number;
  filesystem: TempFilesystem;
}

function mountPoint(value: string): string {
  return value
    .replaceAll("\\040", " ")
    .replaceAll("\\011", "\t")
    .replaceAll("\\012", "\n")
    .replaceAll("\\134", "\\");
}

function contains(mount: string, dir: string): boolean {
  const relative = path.relative(mount, dir);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/** Identify the filesystem containing `dir`, using Linux's mount table when available. */
export function tempFilesystem(dir: string, mountsFile = "/proc/self/mounts"): TempFilesystem {
  if (process.platform !== "linux") return "unknown";
  let mounts: string;
  try {
    mounts = readFileSync(mountsFile, "utf8");
  } catch {
    if (mountsFile !== "/proc/self/mounts") return "unknown";
    try {
      mounts = readFileSync("/proc/mounts", "utf8");
    } catch {
      return "unknown";
    }
  }
  let resolved = dir;
  try {
    resolved = realpathSync(dir);
  } catch {
    // statfs below still answers capacity; an unresolved path simply cannot
    // be matched to a more specific mount.
  }
  let best: { mount: string; type: string } | undefined;
  for (const line of mounts.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 3) continue;
    const mount = mountPoint(fields[1] ?? "");
    if (!contains(mount, resolved)) continue;
    if (best === undefined || mount.length > best.mount.length)
      best = { mount, type: fields[2] ?? "" };
  }
  if (best === undefined) return "unknown";
  return best.type === "tmpfs" ? "tmpfs" : "other";
}

/** Read free and total temp capacity, or undefined when statfs is unavailable. */
export function readTempResources(
  dir: string = os.tmpdir(),
  mountsFile = "/proc/self/mounts",
): TempResources | undefined {
  try {
    const stat = statfsSync(dir);
    const unit = stat.bsize;
    const free = stat.bavail ?? stat.bfree;
    if (!Number.isFinite(unit) || unit <= 0 || !Number.isFinite(free)) return undefined;
    const freeBytes = Math.max(0, Math.floor(free * unit));
    const totalBytes = Math.max(0, Math.floor(stat.blocks * unit));
    return {
      freeBytes,
      totalBytes,
      filesystem: tempFilesystem(dir, mountsFile),
    };
  } catch {
    return undefined;
  }
}

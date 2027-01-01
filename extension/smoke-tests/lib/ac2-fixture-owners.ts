/**
 * Ownership for the tokenized AC2 fixture names. A name records the parent PID that
 * chose it; a later process can therefore reap an abandoned run without touching a
 * live sibling's files. Dead names are not siblings: if reaping fails, they remain
 * visible to the directory judgment instead of disappearing from the evidence.
 */
import { readdirSync, rmSync } from "node:fs";
import * as path from "node:path";

const AC2_OWNER = /-(\d+)-2719ac2(?:-|\.ts$)/;

function ownerPid(name: string): number | null {
  const match = AC2_OWNER.exec(name);
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/** True only for a process that still exists. Unknown errors fail closed: an owner
 * that cannot be proved dead is not a stale file this process may delete. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code !== "ESRCH";
  }
}

/** Whether this name belongs to a different, live AC2 run. Own and dead-owner names
 * return false so the caller continues to judge them. */
export function isAc2Sibling(name: string): boolean {
  const pid = ownerPid(name);
  return pid !== null && pid !== process.pid && alive(pid);
}

/** Remove AC2 files whose recorded owner is gone. The current process and live
 * siblings are left alone; a failed removal is judged by the caller on the next read. */
export function reapStaleAc2(fixtures: string): void {
  for (const name of readdirSync(fixtures)) {
    if (!name.startsWith("generated-timing-")) continue;
    const pid = ownerPid(name);
    if (pid === null || pid === process.pid || alive(pid)) continue;
    try {
      rmSync(path.join(fixtures, name), { force: true });
    } catch {
      // The directory judgment must see the leftover if it could not be removed.
    }
  }
}

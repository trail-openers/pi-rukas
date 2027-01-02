/** Own the per-spawn prompt/scratch tree for the whole child lifetime. */

import type { ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import { type RemoveDir, cleanupSpawn } from "./child-scratch.ts";
import { settleChildExit, startExitWait } from "./spawn-exit-await-session.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { writeRolePromptFile } from "./spawn-support.ts";

export interface SpawnTempResources {
  tmpDir: string;
  tmpPromptFile: string;
  child?: ChildProcess;
  killed?: () => boolean;
  settled?: boolean;
  reapFailed?: boolean;
  permissions?: {
    broker?: { stop(): void };
    stopForgeBroker(): void;
  };
}

/**
 * Allocate one spawn's prompt tree and remove it in a finally around the whole
 * dispatch, including setup failures before a ChildProcess exists. If setup
 * failed after spawning, end and reap that child before removing its scratch.
 */
export async function withSpawnTempDir<T>(
  role: string,
  promptFile: string,
  run: (resources: SpawnTempResources) => Promise<T>,
  rm?: RemoveDir,
): Promise<T> {
  const systemPrompt = await fs.readFile(promptFile, "utf8");
  const { tmpDir, tmpPromptFile } = await writeRolePromptFile(role, systemPrompt);
  const resources: SpawnTempResources = { tmpDir, tmpPromptFile };
  try {
    return await run(resources);
  } finally {
    const reapChild = async (): Promise<boolean> => {
      if (resources.reapFailed === true) return false;
      const child = resources.child;
      if (child === undefined || resources.settled === true) return true;
      killProcessTree(child);
      let reaped = true;
      await settleChildExit(
        child,
        startExitWait(child, resources.killed ?? (() => true)),
        (result) => {
          reaped = result;
        },
      );
      return reaped;
    };
    await cleanupSpawn(tmpDir, role, resources.permissions, reapChild, rm);
  }
}

/** Spawn a child with piped stdio and clean its per-spawn tree on a synchronous throw. */

import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { removeSpawnTempDir } from "./child-scratch.ts";
import { traceWarn } from "./trace.ts";

/** A child whose three stdio pipes are present, as this spawn call requests. */
export type PipedChildProcess = ChildProcess & {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
};

/** Spawn a child, removing its per-spawn tree if process creation throws. */
export async function spawnChildProcess(
  command: string,
  args: string[],
  childTmp: string,
  role: string,
  options: SpawnOptions & { onThrow?: () => void },
): Promise<PipedChildProcess> {
  const { onThrow, ...spawnOptions } = options;
  try {
    return spawn(command, args, spawnOptions) as PipedChildProcess;
  } catch (err) {
    try {
      onThrow?.();
    } catch (cleanupError) {
      traceWarn(
        `spawn cleanup: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
      );
    }
    await removeSpawnTempDir(childTmp, role);
    throw err;
  }
}

/** The single runs root used by transcript writers and every /runs reader. */

import os from "node:os";
import path from "node:path";

/** Portable spelling of the default, shared with the headless input inventory. */
export const RUNS_DIR_DEFAULT = "~/.pi/agent/ensemble-runs";

/**
 * Resolve the runs root at call time. An explicit reader root keeps its
 * existing meaning; otherwise PI_ENSEMBLE_RUNS_DIR relocates both reads and
 * writes. Without either override, PI_AGENT_DIR retains the writer's existing
 * default and the usual home directory is the fallback.
 */
export function runsRoot(rootDir?: string): string {
  if (rootDir !== undefined) return rootDir;
  const configured = process.env.PI_ENSEMBLE_RUNS_DIR;
  if (configured) return path.resolve(configured);
  const agentDir = process.env.PI_AGENT_DIR;
  if (agentDir !== undefined) return path.resolve(agentDir, "ensemble-runs");
  return path.resolve(os.homedir(), RUNS_DIR_DEFAULT.replace(/^~\//, ""));
}

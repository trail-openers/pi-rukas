/** The single root used by transcript writers and readers. */

import os from "node:os";
import path from "node:path";

/**
 * Resolve at call time so an operator can relocate both sides of the runs
 * tree without restarting the extension. PI_AGENT_DIR remains the fallback
 * agent directory; the conventional default is ~/.pi/agent/ensemble-runs.
 */
export function runsRoot(): string {
  const relocated = process.env.PI_ENSEMBLE_RUNS_DIR;
  if (relocated !== undefined) return relocated;
  const agentDir = process.env.PI_AGENT_DIR ?? path.join(os.homedir(), ".pi", "agent");
  return path.join(agentDir, "ensemble-runs");
}

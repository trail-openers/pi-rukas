/** Live-default rows for the current headless input contract. */

import { pyprojectKeyedWalkEnabled } from "../../src/agents-md/pyproject.ts";
import { leanGlobLinearEnabled } from "../../src/lean/protected-glob-linear-switch.ts";
import { leanVerifyRosterReuseEnabled } from "../../src/lean-verify-roster-reuse-switch.ts";
import { planBaseProbeEnabled } from "../../src/plan-base-probe-switch.ts";
import { planStragglerGraceMs } from "../../src/plan-straggler.ts";
import { probeWriteGuardEnabled } from "../../src/public-hygiene-config.ts";
import { refusalLoopEnabled } from "../../src/refusal-loop-detector.ts";

/** Each name and the reader whose unset answer must equal HEADLESS_INPUTS.default. */
export const LIVE_INPUTS: [string, () => unknown][] = [
  ["PI_ENSEMBLE_LEAN_GLOB_LINEAR", leanGlobLinearEnabled],
  ["PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE", leanVerifyRosterReuseEnabled],
  ["PI_ENSEMBLE_PLAN_BASE_PROBE", planBaseProbeEnabled],
  ["PI_ENSEMBLE_PLAN_STRAGGLER_GRACE_MS", planStragglerGraceMs],
  ["PI_ENSEMBLE_PROBE_WRITE_GUARD", probeWriteGuardEnabled],
  ["PI_ENSEMBLE_PYPROJECT_KEYED_WALK", pyprojectKeyedWalkEnabled],
  ["PI_ENSEMBLE_REFUSAL_LOOP", refusalLoopEnabled],
];

/** Master switches that must also be cleared when checking a default. */
export const SWITCHES: Record<string, string> = {
  PI_ENSEMBLE_REFUSAL_LOOP: "PI_ENSEMBLE_DISPATCH_CAPS",
};

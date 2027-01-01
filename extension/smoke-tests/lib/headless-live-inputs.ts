/** Live-default rows for the current headless input contract. */

import { pyprojectKeyedWalkEnabled } from "../../src/agents-md/pyproject.ts";
import { directProofReviewSkip } from "../../src/lean-direct-proof-review-switch.ts";
import { leanGlobLinearEnabled } from "../../src/lean/protected-glob-linear-switch.ts";
import { planBaseProbeEnabled } from "../../src/plan-base-probe-switch.ts";
import { planStragglerGraceMs } from "../../src/plan-straggler.ts";

/** Each name and the reader whose unset answer must equal HEADLESS_INPUTS.default. */
export const LIVE_INPUTS: [string, () => unknown][] = [
  ["PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP", () => directProofReviewSkip() !== undefined],
  ["PI_ENSEMBLE_LEAN_GLOB_LINEAR", leanGlobLinearEnabled],
  ["PI_ENSEMBLE_PLAN_BASE_PROBE", planBaseProbeEnabled],
  ["PI_ENSEMBLE_PLAN_STRAGGLER_GRACE_MS", planStragglerGraceMs],
  ["PI_ENSEMBLE_PYPROJECT_KEYED_WALK", pyprojectKeyedWalkEnabled],
];

/** Master switches that must also be cleared when checking a default. */
export const SWITCHES: Record<string, string> = {};

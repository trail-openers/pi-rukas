/** Live-default rows for the current headless input contract. */

import { planStragglerGraceMs } from "../../src/plan-straggler.ts";

/** Each name and the reader whose unset answer must equal HEADLESS_INPUTS.default. */
export const LIVE_INPUTS: [string, () => unknown][] = [
  ["PI_ENSEMBLE_PLAN_STRAGGLER_GRACE_MS", planStragglerGraceMs],
];

/** Master switches that must also be cleared when checking a default. */
export const SWITCHES: Record<string, string> = {};

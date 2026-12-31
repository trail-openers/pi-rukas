#!/usr/bin/env bun
/** The baseline-probe setup lever is call-time, default-on, and off only for literal 0. */
import { leanBaselineBaseSetupEnabled } from "../src/lean/baseline-base-setup-switch.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const ENV = "PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP";
for (const [value, enabled] of [
  [undefined, true],
  ["1", true],
  ["", true],
  ["false", true],
  ["0", false],
] as const)
  await withEnv({ [ENV]: value }, async () => {
    assert(leanBaselineBaseSetupEnabled() === enabled, `${ENV}=${String(value)} reads ${String(enabled)}`);
  });
assert(
  HEADLESS_INPUTS.some((entry) => entry.name === ENV && entry.default === true),
  `the headless inventory carries the default-on ${ENV} row`,
);
process.exit(failures());

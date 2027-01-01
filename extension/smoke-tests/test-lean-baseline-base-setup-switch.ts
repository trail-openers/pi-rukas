#!/usr/bin/env bun
/** The baseline-probe setup lever is call-time, default-on, and off only for literal 0. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { leanBaselineBaseSetupEnabled } from "../src/lean/baseline-base-setup-switch.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { HEADLESS_INPUTS_LEAN } from "../src/headless/inputs-lean.ts";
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
    assert(
      leanBaselineBaseSetupEnabled() === enabled,
      `${ENV}=${String(value)} reads ${String(enabled)}`,
    );
  });

const row = HEADLESS_INPUTS_LEAN.find((input) => input.name === ENV);
assert(
  row?.type === "boolean" && row.default === true,
  "the lean input inventory carries the default-on flag",
);
assert(
  HEADLESS_INPUTS.some((input) => input.name === ENV),
  "the assembled headless inventory carries the baseline-probe lever",
);
const doc = readFileSync(path.join(import.meta.dir, "../../docs/configuration.md"), "utf8");
assert(doc.includes(`\`${ENV}\``), `docs/configuration.md carries a row for ${ENV}`);

process.exit(failures());

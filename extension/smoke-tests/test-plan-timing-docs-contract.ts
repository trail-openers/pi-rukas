#!/usr/bin/env bun
/** Documentation contract for plan child/round timing observability. */
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..", "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const headless = read("docs/headless.md");
const troubleshooting = read("docs/troubleshooting.md");
const configuration = read("docs/configuration.md");
const baseline = read("docs/fixtures/plan-timing-baseline.md");

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

assert(
  headless.includes("childDurations[]") && headless.includes("gateRounds[]") && headless.includes("durationMs"),
  "headless plan schema names childDurations and gateRounds with durationMs",
);
assert(
  headless.includes("unreported `model` stays absent") && headless.includes("`replayed`"),
  "headless schema preserves absent models and cache replay",
);
assert(
  troubleshooting.includes("=== CHILD/ROUND DURATIONS ===") && troubleshooting.includes("strict retry"),
  "troubleshooting names the rendered child/round section and strict retry",
);
assert(
  configuration.includes("PI_ENSEMBLE_MODEL_ADVERSARIAL_DEVELOPER") &&
    configuration.includes("PI_ENSEMBLE_SUBAGENT_MODEL") &&
    configuration.includes("BOTH the plan gap gate and the work adversarial reviewer"),
  "configuration warns that the adversarial model knob moves both reviewers",
);
for (const figure of ["89", "320", "67 percent", "3.6 minutes", "8.8 minutes", "664 seconds", "1014 seconds"]) {
  assert(baseline.includes(figure), `measured baseline retains ${figure}`);
}
assert(
  baseline.includes("**not targets**") && baseline.includes("No cost or token figures"),
  "measured figures are explicitly non-targets and exclude cost/token figures",
);

process.exit(exit);

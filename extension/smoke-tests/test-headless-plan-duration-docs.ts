#!/usr/bin/env bun
/**
 * The headless plan duration contract is caller-facing prose: a short caller
 * timeout otherwise looks like a hung driver. Pin the observed range, the lack
 * of an overall cap, the caller-timeout advice and the concurrency warning to
 * the plan section, and keep the published flags free of a plan timeout.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PLAN_FLAGS } from "../src/headless/plan.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const headless = readFileSync(path.join(ROOT, "docs", "headless.md"), "utf8");
const planStart = headless.indexOf("- **`plan`**");
const planEnd = planStart < 0 ? -1 : headless.indexOf("\n- **`research`**", planStart);
const planSection = planStart >= 0 && planEnd > planStart ? headless.slice(planStart, planEnd) : "";

assert(planSection.length > 0, "docs/headless.md has a plan subcommand section");

const timeoutFlags = PLAN_FLAGS.filter((flag) => /timeout|deadline/i.test(flag));
assert(
  timeoutFlags.length === 0,
  `PLAN_FLAGS publishes no plan timeout or deadline flag (got ${timeoutFlags.join(", ") || "none"})`,
);

const REQUIRED = [
  ["25 to 40 minutes per ticket", "the observed duration range"],
  ["Observed field experience", "the duration is labelled as observed field experience"],
  ["no overall wall-clock cap", "headless plan has no overall wall-clock cap"],
  ["only per-child bounds", "only individual children are bounded"],
  ["caller's own timeout", "the caller owns the timeout"],
  ["60 minutes", "the caller-timeout example is well above the longest run"],
  [
    "Concurrent plan runs share the model endpoint and slow each other",
    "concurrent plan runs share and slow the model endpoint",
  ],
  [
    "run few at a time or raise the caller timeout accordingly",
    "the concurrency advice is to run few or raise the caller timeout",
  ],
] as const;

function problems(section: string): string[] {
  const missing = REQUIRED.filter(([needle]) => !section.includes(needle)).map(
    ([, label]) => label,
  );
  if (section.includes("--timeout") || section.includes("--deadline")) {
    missing.push("the plan section does not advertise a timeout or deadline flag");
  }
  const withoutNegatedCap = section.replace("no overall wall-clock cap", "");
  if (/\bcap\b/i.test(withoutNegatedCap)) {
    missing.push("the plan section does not add an overall cap claim");
  }
  if (section.includes("PI_ENSEMBLE_PLAN_TIMEOUT_MS")) {
    missing.push("the classic plan timeout knob is not attributed to headless plan");
  }
  return missing;
}

const actualProblems = problems(planSection);
assert(
  actualProblems.length === 0,
  `the plan section carries the complete duration contract${actualProblems.length > 0 ? `: ${actualProblems.join("; ")}` : ""}`,
);

// Mutation canaries: the gate must reject both a newly claimed cap and a
// changed observed range, rather than merely accepting the current prose.
const capMutant = `${planSection}\nHeadless plan has a 30-minute overall wall-clock cap.`;
assert(
  problems(capMutant).includes("the plan section does not add an overall cap claim"),
  "a mutant that adds an overall cap claim is rejected",
);
const rangeMutant = planSection.replace("25 to 40 minutes per ticket", "20 to 30 minutes per ticket");
assert(
  rangeMutant !== planSection && problems(rangeMutant).includes("the observed duration range"),
  "a mutant that changes the observed range is rejected",
);
const knobMutant = `${planSection}\nPI_ENSEMBLE_PLAN_TIMEOUT_MS bounds headless plan.`;
assert(
  problems(knobMutant).includes("the classic plan timeout knob is not attributed to headless plan"),
  "a mutant that attributes the classic plan timeout knob to headless plan is rejected",
);

process.exit(exit);

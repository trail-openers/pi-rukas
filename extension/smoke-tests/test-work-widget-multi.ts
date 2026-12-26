#!/usr/bin/env bun
/**
 * #288 — a lifecycle scrollback line names its issue only when more than one
 * cycle is live.
 */

import * as lifecycle from "../src/lifecycle-events.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`✓ ${msg}`);
  } else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// --------------------------------------------- lifecycle attribution

{
  // With one cycle live the tag is noise and must be suppressed; with two it
  // is the only thing telling otherwise byte-identical lines apart.
  lifecycle.setLiveCycleCount(1);
  const single = lifecycle.formatLine({
    kind: "step-started",
    jobId: "develop",
    label: "develop",
    role: "develop",
    stepNumber: 4,
    stepTotal: 9,
    issue: 101,
  });
  assert(
    single === "▸ ensemble: ▶ step 4/9 develop started",
    `single-cycle scrollback is byte-identical (got "${single}")`,
  );

  lifecycle.setLiveCycleCount(2);
  const multi = lifecycle.formatLine({
    kind: "step-started",
    jobId: "develop",
    label: "develop",
    role: "develop",
    stepNumber: 4,
    stepTotal: 9,
    issue: 101,
  });
  assert(/#101/.test(multi), "with two cycles live the line names its issue");
  assert(
    multi.startsWith("▸ ensemble: #101 ▶"),
    "the tag sits after the prefix so the glyph column stays aligned",
  );
  lifecycle.setLiveCycleCount(0);
}

console.log(`\nexit ${exit}`);
process.exit(exit);

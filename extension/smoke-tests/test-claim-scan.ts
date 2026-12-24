#!/usr/bin/env bun
/**
 * The verdict's reading of findings, by severity and threshold.
 *
 * A MEDIUM finding is disclosed at the default threshold and blocks only when
 * the project sets a MEDIUM bar: the severity decides, the project's threshold
 * decides whether it blocks.
 */

import { computeVerdict } from "../src/lens-review-format.ts";
import type { Finding } from "../src/lens-review.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

{
  const mk = (severity: Finding["severity"]): Finding => ({
    lens: "CLAIM_SCAN",
    severity,
    path: "docs/a.md",
    line: 1,
    title: `finding (${severity})`,
    description: "",
  });
  assert(
    computeVerdict([mk("MEDIUM")], []) === "APPROVED",
    "a MEDIUM finding is disclosed at the default threshold",
  );
  assert(
    computeVerdict([mk("MEDIUM")], [], "MEDIUM") === "ISSUES_FOUND",
    "...and a MEDIUM bar blocks on it",
  );
  assert(computeVerdict([], []) === "APPROVED", "no findings approve");
}

console.log(`\nexit ${exit}`);
process.exit(exit);

#!/usr/bin/env bun
/**
 * plan-body-layout — the built-in default layout files today's bytes.
 *
 * `fixtures/plan-layout/default.json` holds, for every case in
 * `lib/plan-layout-cases.ts`, the body the filed-body assembly wrote BEFORE the
 * layout seam existed. Each case is filed again through `finalDraftBody`, which now
 * arranges its parts with `DEFAULT_PLAN_LAYOUT`, and must come out byte for byte the
 * same: the seam opens a place for another layout without moving one byte of the
 * default. A change to the default layout fails here by name; the fixture is the
 * record of what operators have been reading, so it changes only with the layout
 * on purpose.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { layoutCases } from "./lib/plan-layout-cases.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** The first line on which two bodies differ, for a failure that says where. */
function firstDifference(want: string, got: string): string {
  const a = want.split("\n");
  const b = got.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return `line ${i + 1}: want ${JSON.stringify(a[i])}, got ${JSON.stringify(b[i])}`;
    }
  }
  return "same lines";
}

const golden: Record<string, string> = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "fixtures/plan-layout/default.json"), "utf8"),
);
const cases = layoutCases();

assert(
  JSON.stringify(Object.keys(cases)) === JSON.stringify(Object.keys(golden)),
  "every case has a snapshot and every snapshot a case",
);
for (const [name, want] of Object.entries(golden)) {
  const got = cases[name];
  assert(
    got === want,
    got === want
      ? `default layout: "${name}" is byte for byte today's body`
      : `default layout: "${name}" differs from today's body at ${firstDifference(want, got ?? "")}`,
  );
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-layout-default`);
process.exit(exit);

#!/usr/bin/env bun
/**
 * roundTip is validated as a full 40-hex SHA, not just a string.
 *
 * The lens-fix fence record is read through an untyped cast, so a `roundTip`
 * that is a good string but a bad revision reaches the gate whole. The delta
 * would then be measured from something git will not resolve. The validator
 * refuses the shape at the read. This test pins that against the live
 * `lensFixFenceFindings`.
 */

import { lensFixFenceFindings } from "../src/work-driver-lens-fix-fence-validate.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const roundTip = "0123456789abcdef0123456789abcdef01234567";
const snap = {
  workstreamId: "ws-1",
  worktree: "/tmp/wt",
  findings: '[{"path":"a.txt","severity":"MEDIUM","title":"t","suggestion":"s"}]',
  roundTip,
  round: 1,
  declared: ["a.txt"],
  named: ["a.txt"],
  candidates: ["b.txt"],
  fence: {
    id: "fence-1",
    ceilingBasis: "plan",
    admits: ["a.txt"],
    cycleOwned: [],
    declared: ["a.txt"],
    helperDirs: [],
    passChanged: [],
    outOfScope: [],
    ceiling: 3,
    admittingSlots: 1,
  },
};

console.log("# roundTip is validated as a full 40-hex SHA, not just a string");
{
  assert(
    lensFixFenceFindings(snap).length === 0,
    "non-vacuity: a record whose roundTip is a full 40-hex SHA validates clean",
  );
  const shapes: [string, string][] = [
    ["a1b2c3d", "a 7-char abbreviation"],
    ["HEAD", "a revision token rather than an id"],
    [roundTip.slice(0, 39), "a 39-char truncation of a real SHA"],
    [`${roundTip.slice(0, 39)}Z`, "a 40-char string that is not hex"],
    [roundTip.toUpperCase(), "a 40-char uppercase SHA"],
  ];
  for (const [value, label] of shapes) {
    const bad = lensFixFenceFindings({ ...snap, roundTip: value });
    assert(
      bad.length === 1 && (bad[0]?.includes("roundTip") ?? false) && (bad[0]?.includes("40-hex") ?? false),
      `${label} (${JSON.stringify(value.slice(0, 12))}) is refused, naming roundTip: ${JSON.stringify(bad)}`,
    );
  }
  const missing = lensFixFenceFindings({ ...snap, roundTip: undefined });
  assert(
    missing.some((f) => f.includes("roundTip")),
    "an absent roundTip is refused too (the field is not optional)",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);

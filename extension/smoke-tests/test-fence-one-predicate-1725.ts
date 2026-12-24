#!/usr/bin/env bun
/**
 * #1725 round 3 — ONE fence predicate, the spelling table.
 *
 * `fenceMatches` is the one predicate every fence reads. The table drives
 * every fence spelling — bare dir, trailing slash, `dir/*`, `dir/**`,
 * backticked markup, annotation, a real glob and an exact file — through it
 * and pins the answer for each row.
 */

import { fenceMatches } from "../src/work-driver-declared-path.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ── A — the ONE fence predicate, as a unit table ─────────────────────────────
{
  const dir = "extension/src";
  const file = "extension/src/review-ledger-pass.ts";
  const rows: Array<[string, string, boolean]> = [
    [dir, file, true],
    [`${dir}/`, file, true],
    [`${dir}/*`, file, true],
    [`${dir}/**`, file, true],
    ["`extension/src/**`", file, true],
    ["extension/src/** (note)", file, true],
    ["**extension/src/**", file, true],
    ["./extension/src/**", file, true],
    // A real glob entry (a pathspec char survives the directory reading) goes
    // through the converge gate's OWN segment-anchored matcher.
    ["extension/src/review-*.ts", file, true],
    [file, file, true],
    // A `*` never spans a `/`, and a sibling named like the directory does not
    // fall inside it.
    ["extension/src/review-ledger-*.ts", "extension/src/deep/review-ledger-x.ts", false],
    ["extension/src", "extension/srcfoo/bar.ts", false],
    ["extension/src/review-ledger.ts", "extension/src/review-ledger-pass.ts", false],
    // An entry that normalises to nothing covers nothing — fail-closed, never
    // a whole-tree fence.
    ["", file, false],
    ["   ", file, false],
    ["*", file, false],
  ];
  let bad = "";
  for (const [entry, target, want] of rows) {
    const got = fenceMatches(entry, target);
    if (got !== want) bad += ` [${JSON.stringify(entry)} vs ${target}: ${got} ≠ ${want}]`;
  }
  assert(bad === "", `A: the ONE fence predicate answers every spelling as specified${bad}`);
}

process.exit(exit);

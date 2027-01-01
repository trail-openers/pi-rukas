#!/usr/bin/env bun
/**
 * Issue #2719 AC6 — PRESERVATION. Nothing the timing cases measure may change: same
 * thresholds, same assertions, and a generated fixture's slept line and fail label stay
 * BYTE-CONSTANT for a given fixture.
 *
 * This file PASSES on the base commit by design — it asks behaviour that already holds to
 * keep holding while the sweep is added — and it must still pass at head. It is the
 * regression net for the obvious way a sweep could damage the thing it lives beside. A
 * per-run token belongs in the fixture NAME to keep concurrent owners disjoint; the
 * generated content remains a pure function of that name, not of the wall clock.
 *
 * What is pinned, and why each half is not decoration:
 *
 *   1. The generated content is a PURE function of `(name, ms, pass)`: two writes of the
 *      same name are byte-identical, and the two lines the cases compare — the slept line
 *      and the fail label — contain the name and nothing else. A token derived
 *      independently of the name would make "byte-constant for a given fixture" false;
 *      a per-run token in the name itself is stable for a given fixture and keeps
 *      concurrent owners disjoint.
 *   2. `GENERATED` keeps the loop's own acceptance rules: every name carries the
 *      `generated-timing-` prefix, ends `.ts`, and no name matches `*-live.ts`. That last
 *      one is not hypothetical: `lib/verify-loop.sh` skips `-live.ts` arguments and exits
 *      3 ("no tests ran") on a list that looked non-empty, so a sweep that renamed a
 *      fixture into a live-shaped name would turn the timing suite green-on-nothing.
 *   3. The harness' threshold regexes still match the shapes the shipped loop prints.
 *      These constants are the thresholds the cases assert against; a sweep change that
 *      touched them would silently widen or narrow every timing case.
 *   4. `removeGenerated` remains total and idempotent, so the sweep can call it on names
 *      nothing wrote without changing any case's verdict.
 *
 * The base-commit evidence for each claim is named at the line it comes from.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import {
  CEILING_RE,
  FIXTURES,
  GENERATED,
  HEADER_RE,
  TIME_RE,
  TOTAL_RE,
  removeGenerated,
  writeGenerated,
} from "./lib/verify-loop-timing-harness.ts";

const TAG = `${process.pid}-2719ac6`;
function withRunToken(name: string): string {
  return name.replace(/\.ts$/, `-${TAG}.ts`);
}
const SLOW2 = withRunToken(GENERATED.slow2);
const SLOW1 = withRunToken(GENERATED.slow1);

const ALL_NAMES: string[] = [
  GENERATED.slow6,
  SLOW2,
  SLOW1,
  GENERATED.channelsSlow,
  ...GENERATED.many,
  ...GENERATED.tie,
  ...GENERATED.channelsMany,
  GENERATED.halfFast,
  GENERATED.halfSlow,
  GENERATED.additiveSlow,
  ...GENERATED.readMany,
  GENERATED.listSlow,
];

// ---- 1. Byte-constant for a given fixture: the slept line and the fail label.
{
  const name = SLOW2;
  const p = writeGenerated(name, 2000, true);
  const first = readFileSync(p, "utf8");
  const p2 = writeGenerated(name, 2000, true);
  const second = readFileSync(p2, "utf8");
  assert(
    first === second,
    `AC6: the same fixture written twice is byte-identical (a clock read or content change between writes would break this) (${first.length}B vs ${second.length}B)`,
  );
  const slept = `${JSON.stringify(name)} + ": slept"`;
  assert(
    first.includes(`console.log(${slept});`),
    `AC6: the slept line is the fixture's own name plus a constant suffix, so a caller comparing two runs byte for byte is not comparing elapsed milliseconds (base commit verify-loop-timing-harness.ts:74)`,
  );
  const failing = writeGenerated(SLOW1, 1000, false);
  const failText = readFileSync(failing, "utf8");
  assert(
    path.basename(p).includes(TAG) && path.basename(failing).includes(TAG),
    `AC6 ownership: this run's generated fixtures carry its own token (slow2 ${path.basename(p)}, slow1 ${path.basename(failing)})`,
  );
  assert(
    failText.includes(`console.error("\u2717 ${SLOW1}: generated assertion failed");`),
    `AC6: the fail label is the fixture's own name in a constant phrase, unchanged in shape (base commit verify-loop-timing-harness.ts:75)`,
  );
  assert(
    !/\$\{|Date\.now|process\.pid|performance\.now/.test(first + failText),
    "AC6: no dynamic token expression or clock read appears anywhere in the generated text",
  );
  removeGenerated(p);
  removeGenerated(failing);
}

// ---- 2. Generated names keep the loop's own acceptance rules.
{
  const bad = ALL_NAMES.filter((n) => !n.startsWith("generated-timing-"));
  assert(
    bad.length === 0,
    `AC6: every generated name keeps the generated-timing- prefix (offenders ${JSON.stringify(bad)})`,
  );
  const notTs = ALL_NAMES.filter((n) => !n.endsWith(".ts"));
  assert(
    notTs.length === 0,
    `AC6: every generated name keeps the .ts suffix the loop needs to run it (offenders ${JSON.stringify(notTs)})`,
  );
  const live = ALL_NAMES.filter((n) => n.endsWith("-live.ts"));
  assert(
    live.length === 0,
    `AC6: no generated name matches *-live.ts — lib/verify-loop.sh skips those and can exit 3 (no tests ran) on a list that looked non-empty (offenders ${JSON.stringify(live)})`,
  );
  const dupes = ALL_NAMES.filter((n, i) => ALL_NAMES.indexOf(n) !== i);
  assert(
    dupes.length === 0,
    `AC6: the name sets stay disjoint, which is what stops one case deleting another's input mid-run (#2710) (duplicates ${JSON.stringify(dupes)})`,
  );
  assert(
    ALL_NAMES.every((n) => !n.includes("/")),
    "AC6: generated names stay inside the fixtures directory the loop looks in, one basename each",
  );
}

// ---- 3. The thresholds the timing cases assert against are the shipped shapes.
{
  assert(
    TIME_RE.test("TIME 7 smoke-tests/fixtures/verify-loop/x.ts"),
    "AC6: the TIME row shape is unchanged",
  );
  assert(!TIME_RE.test(" TIME 7 x.ts"), "AC6: the TIME row stays unindented, as case 4 pins");
  assert(
    HEADER_RE.test("SLOWEST: top 3 of 3 (N=30)"),
    "AC6: the summary header shape is unchanged",
  );
  assert(TOTAL_RE.test("TOTAL wall 12  sum 20  max 7"), "AC6: the TOTAL shape is unchanged");
  // The line `lib/verify-timing-ceiling.sh:273` actually prints — `CEILING: <secs>s
  // <file> (ceiling <N>s)` — with the `s` after the seconds value, which the harness' own
  // comment calls the shape pinned exactly (R9).
  assert(
    CEILING_RE.test("CEILING: 9s smoke-tests/fixtures/verify-loop/fixture-slow.ts (ceiling 20s)"),
    "AC6: the CEILING row shape is unchanged (verify-timing-ceiling.sh:273)",
  );
  assert(
    readFileSync(path.join(FIXTURES, "..", "..", "..", "timing-allowlist.json"), "utf8").includes(
      "baseline_count",
    ),
    "AC6: the shrink-only allow-list still carries its baseline_count field — this change does not touch it",
  );
}

// ---- 4. removeGenerated stays total and idempotent, so a sweep may call it freely.
{
  const absent = path.join(FIXTURES, "generated-timing-never-written.ts");
  let threw = "";
  try {
    removeGenerated(absent);
    removeGenerated(absent);
  } catch (e) {
    threw = String(e);
  }
  assert(
    threw === "",
    `AC6: removeGenerated stays non-throwing and idempotent on a name nothing wrote, so the sweep can call it on every name on every route (threw ${JSON.stringify(threw)})`,
  );
}

process.exit(exit);

#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): prose that forbids, a judge with no
 * answer, and prose under a caller or a switch that says something else.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import {
  type Case,
  NO,
  YES,
  drive,
  driveRows,
  forbidding,
  granting,
  md,
  says,
} from "./lib/lean-merge-permission-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  [
    "--merge never beats granting prose",
    { caller: "never", base: md(YES), judge: granting },
    false,
    0,
    /--merge never/,
  ],
  // ── the prose judge, only when nothing above says anything ─────────────────
  ["prose forbids", { base: md(NO), judge: forbidding }, false, 1, /prohibit/],
  [
    "judge unstated",
    { base: md("Be nice."), judge: says({ verdict: "unstated" }) },
    false,
    1,
    /do not address/,
  ],
  [
    "judge throws",
    { base: md(YES), judge: () => Promise.reject(new Error("no model")) },
    false,
    1,
    /no usable answer/,
  ],
  [
    "judge answers nothing",
    { base: md(YES), judge: async () => undefined },
    false,
    1,
    /no usable answer/,
  ],
]);

// ── PI_ENSEMBLE_MERGE_AUTHORITY=0 grants nothing in lean ───────────────────
for (const c of [{}, { base: md("Be nice."), judge: says({ verdict: "unstated" }) }] as Case[]) {
  process.env.PI_ENSEMBLE_MERGE_AUTHORITY = "0";
  const { f, outcome } = await drive("github", c);
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_MERGE_AUTHORITY");
  assert(
    !f.merged && outcome.kind === "refused",
    `PI_ENSEMBLE_MERGE_AUTHORITY=0: nothing merged (${outcome.reason})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());

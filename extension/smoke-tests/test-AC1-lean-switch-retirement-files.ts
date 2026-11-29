#!/usr/bin/env bun
/**
 * #2657 AC1 — the deletion, proved by the file set rather than by the total.
 *
 * `test-AC1-lean-switch-retirement.ts` measures the number AC1 asks for and the absence
 * of every reader; this file holds the half that a total cannot see. A total is a number
 * and a number has many parents — a PR that deleted an unrelated fixture and its harness
 * would print the same figure with all five switches still read at runtime — so the
 * deletion is asserted on which FILES are gone and where a constant that had to survive
 * actually landed.
 *
 * The four whole-file deletions are the issue's own list, each grounded at the base
 * commit. `runner-preflight-switch.ts` (sole export `leanRunnerPreflightEnabled`, read at
 * `specify-attempt.ts:24`, `specify-preflight.ts:45`, `specify-reset.ts:22`,
 * `specify-submodules.ts:29`) and `project-roster-switch.ts` (`leanProjectRosterEnabled`,
 * read at `verify.ts:52`, `engine-facts.ts:10`, `verify-roster.ts:4`,
 * `verify-roster-command.ts:13`) hold nothing else, so the file goes with the reader. The
 * two test files go because their subject is the `off` arm:
 * `test-lean-runner-preflight-switch.ts` asserts "unset is on, `0` is off",
 * `test-lean-prefix-head.ts` is the `PREFIX_HEAD` truth table — an arm that cannot be set
 * has no arm left to assert, and a truth table over it pins behaviour that no longer exists.
 *
 * What must NOT be deleted is asserted too, because the whole-file version of this PR
 * would pass the total and break the driver: `review-log.ts` and `specify-reask.ts` each
 * host unrelated live code (the log's other readers, imported by seven review smoke files;
 * `reaskMissing`/`reaskPrompt`/`reaskNote`, imported by `test-lean-specify-reask.ts`), so
 * the reader goes out of the file and the file stays. `specify-gap-switch.ts` is the one
 * exception: with its reader gone it holds only `RED_TEST_GAP`, so the plan moves the
 * constant and deletes the file — the two `RED_TEST_GAP` checks below are the contract
 * that deletion has to satisfy, and they are what reds a PR that leaves a stub behind.
 *
 * `RED_TEST_GAP` moves rather than goes. Five modules import it — `specify.ts:62`,
 * `specify-attempt.ts:26`, `handback.ts:18`, `engine-facts.ts:12`,
 * `headless/work-lean-result.ts:49` — and every one of those survives the retirement, so
 * the value must still be declared exactly once, in the file the plan moves it to
 * (`specify-attempt.ts`, which four of the five already import), and must not come back as
 * a re-export stub whose file owns nothing. It is read as TEXT here and imported by
 * nobody: this file must run on the base tree, on the retired tree, and on every tree
 * between.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const SELF = "test-AC1-lean-switch-retirement-files.ts";
const { assert, failures } = makeAssert();
const check = (cond: boolean, msg: string): void => {
  assert(cond, msg);
  if (!cond) console.error(`✗ FAIL ${SELF}: ${msg}`);
};

const REPO = path.resolve(import.meta.dirname, "..", "..");
const LEAN = "extension/src/lean";
const at = (rel: string): string => {
  try {
    return readFileSync(path.join(REPO, rel), "utf8");
  } catch {
    return "";
  }
};

// ── gone: the switch modules and the truth tables of arms that go ────────────
for (const gone of [
  `${LEAN}/runner-preflight-switch.ts`,
  "extension/smoke-tests/test-lean-runner-preflight-switch.ts",
  "extension/smoke-tests/test-lean-prefix-head.ts",
]) {
  check(!existsSync(path.join(REPO, gone)), `${gone} is gone — its switch, or its off-arm truth table, is retired`);
}

// ── stay: files whose READERS are deleted out of them ─────────────────────────
for (const [stays, because] of [
  [`${LEAN}/project-roster-switch.ts`, "#2683 put a second, live lever in this file (`leanRosterTierLocationEnabled`, read by `verify-roster.ts`), so the retired reader leaves and the file stays"],
  [`${LEAN}/review-log.ts`, "the log's other readers, which the review smoke files import"],
  [`${LEAN}/specify-reask.ts`, "reaskMissing / reaskPrompt / reaskNote, which test-lean-specify-reask.ts imports"],
  [`${LEAN}/verify-roster-command.ts`, "the run-start rule that outlives the lever"],
  [`${LEAN}/specify-preflight.ts`, "the probe, which is the switch's on arm"],
  [`${LEAN}/specify-submodules.ts`, "the reset's submodule pass"],
] as const) {
  check(existsSync(path.join(REPO, stays)), `${stays} stays — ${because}`);
}

// The file that stays must still have lost ITS reader: a file kept alive because another ticket
// moved a lever into it is only a retirement if the retired reader actually left. Asserted both
// ways, so neither a stub of my reader nor the loss of the live one can pass.
check(
  !at(`${LEAN}/project-roster-switch.ts`).includes("leanProjectRosterEnabled") &&
    at(`${LEAN}/project-roster-switch.ts`).includes("leanRosterTierLocationEnabled"),
  "project-roster-switch.ts lost leanProjectRosterEnabled and kept #2683's live leanRosterTierLocationEnabled",
);

// ── RED_TEST_GAP: one declaration, in the file its importers already reach ────
{
  const importers = [
    `${LEAN}/specify.ts`,
    `${LEAN}/specify-attempt.ts`,
    `${LEAN}/handback.ts`,
    `${LEAN}/engine-facts.ts`,
    "extension/src/headless/work-lean-result.ts",
  ];
  const stillImporting = importers.filter((f) => at(f).includes("RED_TEST_GAP"));
  check(
    stillImporting.length === importers.length,
    `all five importers still name RED_TEST_GAP — it is a value they need, not a switch (${stillImporting.join(", ")})`,
  );

  const decls = readdirSync(path.join(REPO, LEAN), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .filter((f) => /const RED_TEST_GAP\s*=\s*"red-test-gap"/.test(at(`${LEAN}/${f}`)));
  check(decls.length === 1, `exactly one file declares RED_TEST_GAP (${decls.join(", ") || "none"})`);
  check(
    decls.length === 1 && decls[0] === "specify-attempt.ts",
    `RED_TEST_GAP is declared in specify-attempt.ts, the file four of its five importers already read (${decls.join(", ") || "none"})`,
  );

  // A file kept alive only to re-export a constant another file declares owns nothing:
  // the plan deletes it, so it either still declares the value or it is gone.
  const gapFile = `${LEAN}/specify-gap-switch.ts`;
  check(
    !existsSync(path.join(REPO, gapFile)) || /const RED_TEST_GAP\s*=\s*"red-test-gap"/.test(at(gapFile)),
    `${gapFile} either declares RED_TEST_GAP itself or is deleted — never a re-export stub`,
  );
}

process.exit(failures() === 0 ? 0 : 1);

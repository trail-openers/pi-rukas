#!/usr/bin/env bun
/**
 * A CI job that is ALWAYS skipped is not evidence against the run.
 *
 * The symptom this pins: on a second repository the `/work` driver reported
 * `merged: 0, parked: 12` — no cycle ever reached `merged`. That repo's board
 * carries two Actions workflows (`release-please`, `release-milestone`) whose
 * `if:` conditions never hold on a feature PR, so every PR on that repo has
 * exactly two `completed / skipped` rows and nothing else wrong with it.
 *
 * `gatherMergeEvidence` had one set for those rows and it refused on any
 * membership: `inconclusive.length > 0` → `ok: false` → `contradictsSuccess`
 * returned a sentence → the ci step demoted a green run → `ciRetryCount`
 * climbed → the cycle parked. A permanent failure that reads like a flake.
 *
 * What the check rows CANNOT say is which of the two shapes a skipped row is:
 * a job whose `if:` never applied, or a required gate that gained a
 * `paths-ignore:` and now reports green forever. `gh pr checks` exposes only
 * `name,state,bucket` (#745), and `isRequired` is not among its fields, so no
 * per-row answer exists. The rule these arms pin is therefore the one the data
 * does support:
 *
 *   - a skipped/neutral row is REPORTED, never fatal on its own — the forge's
 *     own required-check verdict (`mergeStateStatus`, which the module already
 *     treats as authoritative) is what says whether a required check is missing;
 *   - the board must still contain something that RAN: when EVERY graded row
 *     is skipped/neutral, nothing executed, and that is the absence of
 *     evidence, which this gate has always refused.
 *
 * The GitLab gatherer already draws the same line (`anyRowExecuted`, in
 * work-driver-merge-evidence-gl.ts): a pipeline in which nothing executed gets
 * the "no checks reported" refusal, while a job the pipeline may fail does not.
 */

import {
  contradictsSuccess,
  gatherMergeEvidence,
} from "../src/work-driver-merge-evidence.ts";
import { GH, GREEN_STATE, fakeGh, passing } from "./lib/merge-authority-evidence-cases.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`✓ ${msg}`);
  } else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** A row as `gh pr checks --json name,state,bucket` reports a skipped job. */
const skipped = (name: string) => ({ name, state: "SKIPPED", bucket: "skipping" });
/** The other spelling of the same verdict — `bucket: "skipped"` from an older gh. */
const skippedAlt = (name: string) => ({ name, state: "SKIPPED", bucket: "skipped" });
/** A row whose verdict rides on `state` alone. */
const skippedStateOnly = (name: string) => ({ name, state: "skipped" });
const neutral = (name: string) => ({ name, state: "NEUTRAL", bucket: "neutral" });

// ────────────────────────────────────────────────────────────────────────────
// The incident's board: everything that runs, passes; two conditionally-gated
// jobs are skipped on every PR, and the forge calls the PR CLEAN.
const nessieBoard = [
  passing("build"),
  passing("unit tests"),
  skipped("release-please"),
  skippedAlt("release-milestone"),
];

{
  const { fn } = fakeGh({ "pr view": GREEN_STATE, "pr checks": JSON.stringify(nessieBoard) });
  const e = await gatherMergeEvidence(fn, "/x", 7, GH);
  assert(
    e.ok === true,
    `a CLEAN PR whose only skipped rows are conditional jobs is mergeable (got ok=${e.ok}, reason ${e.reason ?? "none"})`,
  );
  assert(
    contradictsSuccess(e) === undefined,
    `…and the driver's own read does not contradict a claimed CI success (${contradictsSuccess(
      e,
    )})`,
  );
}

// ────────────────────────────────────────────────────────────────────────────
// CONTROL — the guard the removed arm was really for: a board on which NOTHING
// executed says nothing about the code, and this gate refuses on an absence.
{
  const { fn } = fakeGh({
    "pr view": GREEN_STATE,
    "pr checks": JSON.stringify([skipped("a"), skippedAlt("b"), skippedStateOnly("c")]),
  });
  const e = await gatherMergeEvidence(fn, "/x", 7, GH);
  assert(e.ok === false, "a board whose every row is skipped is still refused");
  assert(
    /skipped/.test(e.reason ?? "") && /a/.test(e.reason ?? "") && /c/.test(e.reason ?? ""),
    `…and the refusal names the rows that never ran (${e.reason})`,
  );
  assert(
    contradictsSuccess(e) !== undefined,
    "…and it still demotes a claimed CI success — silence is never a pass",
  );
}
{
  // `neutral` counts as success to GitHub and is not a run either: a board of
  // nothing but neutral rows has executed no verdict either.
  const { fn } = fakeGh({
    "pr view": GREEN_STATE,
    "pr checks": JSON.stringify([neutral("auto-assign"), skipped("release-please")]),
  });
  const e = await gatherMergeEvidence(fn, "/x", 7, GH);
  assert(e.ok === false, "a board of neutral + skipped is refused too (nothing ran)");
}

// ────────────────────────────────────────────────────────────────────────────
// CONTROLS — every other refusal is untouched by the change.
{
  const { fn } = fakeGh({
    "pr view": GREEN_STATE,
    "pr checks": JSON.stringify([passing("build"), { name: "test", state: "FAILURE", bucket: "fail" }]),
  });
  const e = await gatherMergeEvidence(fn, "/x", 7, GH);
  assert(!e.ok && e.failing.includes("test"), "a failing check still blocks the merge");
  assert(
    /failing/.test(contradictsSuccess(e) ?? ""),
    `…and a demotion names the failing check, not the skipped ones (${contradictsSuccess(e)})`,
  );
}
{
  // The pending arm carries skipped rows alongside it. Before this change the
  // demotion sentence reported the SKIPPED names for a run that was simply
  // still running; the operator was sent at the wrong board.
  const { fn } = fakeGh({
    "pr view": GREEN_STATE,
    "pr checks": JSON.stringify([
      passing("build"),
      { name: "e2e", state: "PENDING", bucket: "pending" },
      skipped("release-please"),
    ]),
  });
  const e = await gatherMergeEvidence(fn, "/x", 7, GH);
  assert(!e.ok, "a still-running check still blocks");
  assert(
    /still running/.test(contradictsSuccess(e) ?? ""),
    `…and the contradiction it reports is the pending check (${contradictsSuccess(e)})`,
  );
  assert(
    e.inconclusive.includes("release-please"),
    "the skipped row is still REPORTED on the refusal, so the operator sees it",
  );
}
{
  // A required-check or review block is branch protection's own answer, and it
  // is the truth the operator needs — not the skipped names riding alongside.
  const { fn } = fakeGh({
    "pr view": JSON.stringify({ mergeStateStatus: "BLOCKED", state: "OPEN" }),
    "pr checks": JSON.stringify([passing("build"), skipped("release-please")]),
  });
  const e = await gatherMergeEvidence(fn, "/x", 7, GH);
  assert(!e.ok, "BLOCKED still blocks with skipped rows on the board");
  assert(
    /BLOCKED/.test(contradictsSuccess(e) ?? ""),
    `…and reports the forge's own verdict as the contradiction (${contradictsSuccess(e)})`,
  );
}

// ────────────────────────────────────────────────────────────────────────────
// #2107's contract is unchanged: an UNRECOGNISED row is "no information" for
// the gatherer (the merge guard is what refuses on it). The new nothing-ran
// guard must not hijack that — an unrecognised row is not a skipped row.
{
  const { fn } = fakeGh({
    "pr view": GREEN_STATE,
    "pr checks": JSON.stringify([{ name: "quality-gate", state: "COMPLETED", bucket: "completed" }]),
  });
  const e = await gatherMergeEvidence(fn, "/x", 7, GH);
  assert(
    e.ok === true,
    `#2107: an unrecognised row alone is still not a gatherer refusal (ok=${e.ok}, reason ${e.reason ?? "none"})`,
  );
  assert(
    e.unrecognised?.length === 1 && e.unrecognised[0] === "quality-gate",
    `…and is still reported to the guard (${JSON.stringify(e.unrecognised)})`,
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);

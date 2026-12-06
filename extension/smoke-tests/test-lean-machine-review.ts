#!/usr/bin/env bun
/**
 * lean/machine — the `review` step's one kind, and where it may go.
 *
 * `review` judges the direct head the run delivered. Its only kind is `done`; the
 * route out depends on the landing switch and on the certificate the review wrote.
 * Every assertion is a pair, so a table that always went one way cannot pass.
 */

import { next, outcomeKindsFor } from "../src/lean/machine.ts";
import { INITIAL_COUNTERS, type LeanRun, type LeanState } from "../src/lean/state.ts";
import { cleanCertificate } from "./lib/lean-ci-land-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function run(state: LeanState, over: Partial<LeanRun> = {}): LeanRun {
  return {
    schema: 1,
    issue: 1,
    version: "test",
    models: {},
    baseSha: "sha",
    branch: "b",
    state,
    counters: { ...INITIAL_COUNTERS },
    steps: [],
    ...over,
  };
}

const HEAD = "a".repeat(40);

assert(
  JSON.stringify(outcomeKindsFor("review")) === JSON.stringify(["done"]),
  "review declares exactly one kind, done",
);

// The fixture import turns the landing switch on for its importers; this block states the
// switch-off case, so it clears the switch first.
delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;

// Without the landing switch, a clean certificate still hands back: the run is a draft
// that reports what review judged.
{
  const out = next(run("review"), { kind: "done", directCertificate: cleanCertificate(HEAD) });
  assert(out.state === "handback", `review done without landing → handback (got ${out.state})`);
  assert(out.counters.reviewDone === true, "review done sets reviewDone on the handback too");
}

// With the switch on and a clean certificate, the run goes on to `ci`.
{
  const prior = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  try {
    const out = next(run("review"), { kind: "done", directCertificate: cleanCertificate(HEAD) });
    assert(out.state === "ci", `review done with landing and a clean certificate → ci (got ${out.state})`);
    assert(out.counters.reviewDone === true, "review done sets reviewDone");
    const noCert = next(run("review"), { kind: "done" });
    assert(noCert.state === "handback", `review done with no certificate → handback (got ${noCert.state})`);
  } finally {
    if (prior === undefined) delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = prior;
  }
}

// A publish that follows a review does not go back through review.
{
  const publishedAgain = next(run("publish", { counters: { ...INITIAL_COUNTERS, reviewDone: true } }), {
    kind: "ok",
  });
  assert(
    publishedAgain.state === "ci",
    `publish ok after review → ci, not back through review (got ${publishedAgain.state})`,
  );
}

process.exit(exit);

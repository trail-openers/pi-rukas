#!/usr/bin/env bun
/**
 * #2212 / #2657 — a specify run whose runner cannot run a test file, and whose base carries an
 * un-sourcesnable submodule, is pinned against the record the release captured.
 *
 * The record is `fixtures/lean-state/specify-off-v0.14.71.json`, written by
 * `fixtures/lean-state/capture-specify-off.ts` — and produced by the SAME harness this test uses
 * (`lib/lean-specify-off-golden.ts`), so a record that agrees is a record of the step and not of
 * two fixtures that drifted apart.
 *
 * #2657 retired the two levers that used to make this arm reachable — the runner preflight and the
 * reset's submodule pass are unconditional in product code now — so the skipped arm survives only
 * as a test seam (`SpecifyDeps.skipPreflight` / `skipSubmoduleInit`). The record it is compared
 * against was re-captured from the shipped build at the same time the levers went, so the comparison
 * pins today's behaviour rather than a release nobody can select. The skipped arm is still worth
 * keeping because it is the only case that isolates the red proof's own verdict from the probe's:
 * with the probe armed the run ends earlier, on the preflight's words, and says nothing about the
 * proof. That is case (d), and it is what makes (a) a claim about the proof rather than about a
 * configuration where the probe never had anything to find.
 *
 * What "byte-identical" means here is R2's definition, and nothing looser: the
 * run's terminal state, its exit code, its terminal reason, and each recorded
 * step's `state`, `key` and `outcome` — kind, reason and `failedRules` included.
 * Every `startedAt`/`endedAt` is masked and the run is driven under a fixed
 * injected clock, so no wall clock can differ. The posted comment body is excluded
 * and `decline` is a spy, so neither arm contacts a forge. The base sha is masked
 * too, for the same reason R2 masks the clock: git abbreviates a sha by the
 * repository's loose-object layout, which a fixture repo built afresh does not
 * reproduce, so pinning it would pin the fixture's object store.
 *
 * The shape is R4's, not the preflight-bug recipe, for a reason the recipe itself
 * shows: a runner that fails on EVERY file is a proof that observed nothing, and
 * `assertRan` throws on that whether the probe ran or not — so the skipped arm needs
 * a child that declares a test whose run gives a non-naming exit-4 failure, which
 * is `unclear`, which the proof DROPS, which is the gap the step reports.
 *
 *   (a) the skipped run is the captured record, field by field;
 *   (b) it left no probe byte in the tree the step dispatched into — the record
 *       comparison alone would pass on a run that paid for the probe and happened
 *       to reach the same verdict;
 *   (d) the control: the SAME repo with the probe armed ends `handed-back` at exit
 *       10 on the preflight's own words, at a different step and a different reason.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import {
  GOLDEN_FIXTURE,
  type GoldenRun,
  driveOffArm,
} from "./lib/lean-specify-off-golden.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

/** The fixture, read once. Its absence is a failure, never a skip. */
function fixture(): { golden?: GoldenRun; problem?: string } {
  try {
    const raw = readFileSync(
      path.resolve(import.meta.dirname, GOLDEN_FIXTURE),
      "utf8",
    );
    return { golden: JSON.parse(raw) as GoldenRun };
  } catch (err) {
    return { problem: (err as Error).message };
  }
}

const { golden: captured, problem } = fixture();
assert(
  captured !== undefined,
  `(fixture) the captured record is present at ${GOLDEN_FIXTURE} (${problem ?? "read"})`,
);

/** Every field R2 names, as one JSON text, so a mismatch prints both sides. */
const rendered = (g: GoldenRun): string => JSON.stringify(g);

// ── (a) + (b) the skipped arm, against the captured record
{
  const decline = { ran: 0, rules: [] as string[] };
  let ran: GoldenRun | undefined;
  let threw: Error | undefined;
  try {
    ran = await driveOffArm(2212, {
      switchOff: true,
      assertNoProbe: true,
      decline,
    });
  } catch (err) {
    threw = err as Error;
  }

  assert(
    threw === undefined,
    `(b) the skipped run completes with no probe (${threw?.message ?? "clean"})`,
  );
  if (ran !== undefined && captured !== undefined) {
    assert(
      rendered(ran) === rendered(captured),
      `(a) the skipped run is the captured record, field by field\n    captured: ${rendered(captured)}\n    run:     ${rendered(ran)}`,
    );
    // Named separately from the whole-record comparison, because a single diff
    // line makes "which half moved" unanswerable from the failure alone.
    assert(
      ran.state === captured.state && ran.code === captured.code,
      `(a) and the run ends ${captured.state} at exit ${String(captured.code)} (got ${ran.state} exit ${String(ran.code)})`,
    );
    const step = ran.steps.find((s) => s.state === "specify");
    const want = captured.steps.find((s) => s.state === "specify");
    assert(
      JSON.stringify(step) === JSON.stringify(want),
      `(a) and the recorded specify step agrees — kind, reason and failedRules (got ${JSON.stringify(step)})`,
    );
    assert(
      (step?.outcome as { kind?: string } | undefined)?.kind === "red-test-gap",
      `(a) which is the red proof's own gap, not the preflight's hand-back (got ${String(
        (step?.outcome as { kind?: string } | undefined)?.kind,
      )})`,
    );
    assert(
      (step?.outcome as { failedRules?: string[] } | undefined)?.failedRules?.[0] ===
        "criterion AC1 has no red test",
      `(a) and the rule WORDING names the criterion the proof could not redden (got ${JSON.stringify(
        (step?.outcome as { failedRules?: string[] } | undefined)?.failedRules,
      )})`,
    );
  }
}

// ── (d) the control: the same repo with the probe armed hands back on the probe
{
  const decline = { ran: 0, rules: [] as string[] };
  const on = await driveOffArm(2212, { switchOff: false, decline });
  assert(
    on.state === "handed-back" && on.code === 10,
    `(d) the same run with the probe armed hands back at exit 10 (got ${on.state} exit ${String(on.code)})`,
  );
  assert(
    on.reason.includes("the test runner could not run a test file"),
    `(d) and it is the PREFLIGHT that ended it, not the red proof (got ${on.reason})`,
  );
  assert(
    JSON.stringify(on) !== JSON.stringify(captured ?? {}),
    "(d) so the skipped record above is a property of the skipped arm, not of this fixture",
  );
}

process.exit(exit);

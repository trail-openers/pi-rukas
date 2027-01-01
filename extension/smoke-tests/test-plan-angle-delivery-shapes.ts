#!/usr/bin/env bun
/**
 * #2703 AC2 — the transport and provider shapes stay DISTINCT from degraded.
 *
 * The degraded arm was added at the END of the failure ladder in
 * `runInvestigation`, so the risk it introduced is a neighbouring shape being
 * re-labelled: an angle killed at a bound, one that reached its bound and
 * emitted the done signal, or one whose provider errored mid-stream all exit
 * with zero delivered items, and all of them now fall through the `items.length
 * > 0` test into the same `ok: false`. Each must keep the wording it had before
 * #2703 — the operator reads these strings in the Technical context line and in
 * the failed-angle list, and "the child delivered nothing it could report"
 * would blame the child for a kill or a provider fault.
 *
 * The two kill rows are the exception to "keep the pre-#2703 wording": a kill
 * had NO arm of its own, so it fell through to degraded and recorded
 * `delivered: false` — reading as a reporting bug when it was a cap. A killed
 * child reports `toolUses: []` because `agent_end.messages` keeps only the last
 * retry segment, so its zero count is an artefact of the kill, not a delivery
 * judgement: it gets its own literal and NO delivery group.
 *
 * Each row isolates ONE field of the dispatch result and holds the rest at the
 * degraded baseline (zero valid items, reporter calls present), so a ladder
 * that reordered or dropped a guard fails exactly one row.
 */

import type { MechanicalInventory } from "../src/plan-draft.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
import {
  PLAN_DEGRADED_FAILURE,
  PLAN_KILLED_FAILURE,
  PLAN_REPORTER_PATH,
  runInvestigation,
} from "../src/plan-investigate.ts";
import { reporterMissingError } from "../src/reporter-preflight.ts";

/** The wording a zero-item angle gets when the reporter was never loaded. */
const REPORTER_MISSING = reporterMissingError(PLAN_REPORTER_PATH);

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

process.env.PI_ENSEMBLE_FORGE = "none";
process.env.PI_ENSEMBLE_PLAN_CACHE = "0";

const DESC = "the plan angle failure ladder keeps transport shapes distinct in plan-investigate.ts";
const INV: MechanicalInventory = { memory: [], related: [], errors: [] };

/** Reporter calls whose arguments the item schema refuses: raw calls, zero items. */
const CALLS = [
  { name: "report_plan_item", arguments: { kind: "not-a-kind", text: "refused", angle: "x" } },
  { name: "report_plan_item", arguments: { kind: "edge-case", text: "   ", angle: "x" } },
];

const USAGE = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, cost: 0.25, turns: 3 };

async function barrier(anglePatch: Record<string, unknown>): Promise<AngleFindings[]> {
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0, role: "explore", text: "prose" };
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) return Promise.resolve({ ...base });
    return Promise.resolve({ ...base, ...anglePatch, toolUses: CALLS, usage: USAGE });
  }) as never;
  const res = await runInvestigation(dispatch, {} as never, {
    type: "bug",
    descriptor: DESC,
    repoRoot: process.cwd(),
    inv: INV,
    priorContext: [],
    codeIdentifiers: [],
    statFn: async () => ({}),
  });
  return res.findings;
}

/** Every angle's failure string, for the "one row, one wording" assertions. */
const failures = (fs: AngleFindings[]): string[] => fs.map((f) => String(f.failure));

{
  // The baseline the three shapes below are compared against: with none of
  // them set, the same zero-item result IS degraded.
  const fs = await barrier({});
  assert(
    failures(fs).every((x) => x === PLAN_DEGRADED_FAILURE),
    "AC2 baseline: with no transport field set, a zero-item angle is degraded",
  );
}

{
  // A kill at a bound is a cap pi-rukas imposed, not a child that had nothing
  // to report, and `toolUses: []` here is the kill's own artefact. `killCause`
  // is the field every downstream classifier must branch on before
  // errorStop/exitCode (types.ts), and the ladder must agree — the same gate
  // the duplicate-risk child uses in plan-investigate.ts.
  const fs = await barrier({ killCause: "timeout", exitCode: 143 });
  assert(
    fs.length > 0 && failures(fs).every((x) => x === PLAN_KILLED_FAILURE),
    `AC2: a zero-item angle killed at a bound gets its own wording, not degraded (got ${
      failures(fs)[0]
    })`,
  );
  assert(
    failures(fs).every((x) => x !== PLAN_DEGRADED_FAILURE && x !== REPORTER_MISSING),
    "AC2: the kill literal is distinct from both the degraded and the reporter-missing literals",
  );
  assert(
    failures(fs).every((x) => !/provider error|reporter may not have loaded/.test(x)),
    "AC2: the kill is not re-labelled as a provider fault or a missing reporter",
  );
  assert(
    fs.every((f) => f.ok === false),
    "AC2: an angle killed at a bound with zero items is not ok",
  );
  assert(
    fs.every((f) => f.delivered === undefined),
    "AC2: a kill records NO delivery marker — a kill is not a delivery judgement",
  );
}

{
  // `endedAsDone` is the sibling shape of a kill: the child reached its bound,
  // emitted the done signal, and exits `ok` with no `killCause`. Same verdict
  // as the kill row above — the point of the pair is that neither field can be
  // silently promoted into the degraded class by the zero-item test.
  const fs = await barrier({ endedAsDone: "reported" });
  assert(
    failures(fs).every((x) => x === PLAN_KILLED_FAILURE),
    `AC2: a zero-item angle that ended as DONE gets the kill wording, not degraded (got ${failures(fs)[0]})`,
  );
  assert(
    failures(fs).every((x) => x !== PLAN_DEGRADED_FAILURE && x !== REPORTER_MISSING),
    "AC2: the ended-as-DONE literal is distinct from both the degraded and the reporter-missing literals",
  );
  assert(
    fs.every((f) => f.ok === false),
    "AC2: an angle that ended as DONE with zero items is not ok",
  );
  assert(
    fs.every((f) => f.delivered === undefined),
    "AC2: ended-as-DONE records NO delivery marker, as for the kill",
  );
}

{
  // The provider error is the one field the ladder DOES branch on ahead of the
  // degraded arm: a child the provider terminated mid-stream is not the child
  // that wrote schema-invalid arguments, and the wording names the provider.
  const fs = await barrier({ errorStop: { reason: "error", message: "429 status code" } });
  assert(
    failures(fs).every((x) => x === "provider error mid-stream"),
    `AC2: errorStop keeps its own wording and is NOT labelled degraded (got ${failures(fs)[0]})`,
  );
  assert(
    failures(fs).every((x) => x !== PLAN_DEGRADED_FAILURE),
    "AC2: the provider-error string is not the degraded string",
  );
  assert(
    fs.every((f) => f.delivered === false),
    "AC2: the errorStop shape still records the delivery marker it shares with degraded",
  );
}

{
  // The dispatch's own `ok: false` outranks everything, including an errorStop
  // on the same result. A pid-less synthetic exit code is not a real process
  // status, so the operator must see that fact rather than an invented exit.
  const fs = await barrier({ ok: false, exitCode: 1, errorStop: { reason: "error" } });
  assert(
    failures(fs).every(
      (x) => x === "dispatch failed or timed out (process ended without a real exit status)",
    ),
    `AC2: ok:false outranks errorStop without inventing an exit code (got ${failures(fs)[0]})`,
  );
  assert(
    failures(fs).every((x) => x !== PLAN_DEGRADED_FAILURE),
    "AC2: a failed dispatch is not labelled degraded",
  );
}

{
  // The arm order is load-bearing: with rawCalls > 0 and a provider error, the
  // provider arm must win over the reporter-missing arm, and the degraded arm
  // must win over neither. One fixture, four literals, no two alike.
  const [provider] = await barrier({ errorStop: { reason: "error" } });
  const [transport] = await barrier({ ok: false, exitCode: 7 });
  const [killed] = await barrier({ killCause: "inactivity" });
  const [degraded] = await barrier({});
  const distinct = new Set([
    provider?.failure,
    transport?.failure,
    killed?.failure,
    degraded?.failure,
  ]);
  assert(
    distinct.size === 4,
    `AC2: the four shapes produce four distinct failure literals (got ${[...distinct].join(" | ")})`,
  );
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-shapes`);
process.exit(exit);

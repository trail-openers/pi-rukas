#!/usr/bin/env bun
/**
 * #2943 AC4 — the proof review's finding counts are NUMBERS on its outcome.
 *
 * The field evidence in the ticket is two lean cycles that died on the review step's token
 * budget with `findings=0 proven=0`, and the only place those numbers existed was the tail of
 * the step's reason string. A host that wants to say "the reviewer spent its whole budget
 * filing nothing" has to parse prose for it, and prose is the one thing a reason line is
 * allowed to reword. So the same three counts are now typed fields on the outcome —
 * `findings`, `proven`, `unproven` — emitted by the same reader that spells the reason line,
 * on both the done arm and the incomplete arm (the incomplete arm is the one the field
 * evidence lives on).
 *
 * The durable record is the reason this is worth typing: `assertRun` refuses a field a step
 * may not own, so these counts belong to the `review` step and to no one else, and a
 * hand-edited run file cannot claim counts no check produced.
 */

import { buildOutcome, outcomeProblem, progressProblem } from "../src/lean/state-outcome.ts";
import type { LeanState } from "../src/lean/state.ts";
import { proofCounts } from "../src/lean-direct-proof-telemetry.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const J = (proven: boolean, regression?: boolean, refused?: true) => ({
  finding: {
    severity: "HIGH" as const,
    claim: "c",
    path: "p.ts",
    check: "checks/c.sh",
    command: "bash c.sh",
  },
  verdict: {
    proven,
    ...(regression === undefined ? {} : { regression }),
    ...(refused ? { refused } : {}),
    why: "w",
  },
});

// (N1) the three counts, from a review that filed findings with some proven and some not.
{
  const judged = [J(true, true), J(true, false), J(false), J(false), J(false, undefined, true)];
  const c = proofCounts(judged, 5);
  assert(c.findings === 5, `(N1) findings is what the reviewer filed (${String(c.findings)})`);
  assert(c.proven === 2, `(N1) proven counts the checks that proved (${String(c.proven)})`);
  assert(c.unproven === 3, `(N1) unproven is the complement, refused included (${String(c.unproven)})`);
  assert(
    c.findings === c.proven + c.unproven,
    "(N1) the three are one partition of the filed findings",
  );
}

// (N2) the ticket's own shape: budget exhausted, nothing filed.
{
  const c = proofCounts([], 0);
  assert(
    c.findings === 0 && c.proven === 0 && c.unproven === 0,
    `(N2) a reviewer that filed nothing reads as zeroes, not absence (${JSON.stringify(c)})`,
  );
}

// (N3) they agree with the reason line's tail — one reader, no second channel.
{
  const judged = [J(true), J(false)];
  const c = proofCounts(judged, 2);
  assert(c.findings === 2 && c.proven === 1 && c.unproven === 1, "(N3) counts agree with the judged rows");
}

// (N4) the durable record accepts them on a `review` step…
{
  const oc = { kind: "done", reason: "r", findings: 4, proven: 3, unproven: 1 };
  assert(outcomeProblem(oc, "review") === undefined, "(N4) the record accepts the counts on a review step");
  const built = buildOutcome(oc, "review") as unknown as Record<string, unknown>;
  assert(
    built.findings === 4 && built.proven === 3 && built.unproven === 1,
    "(N4) and they survive the load round-trip",
  );
}

// (N5) …and refuses them anywhere else: a step that ran no checks cannot state their counts.
for (const state of ["direct", "publish", "handback", "ci"] as const) {
  const why = outcomeProblem({ kind: "done", findings: 1 }, state);
  assert(
    typeof why === "string" && /only recorded by a review step/.test(why),
    `(N5) a ${state} step may not carry the counts (${String(why)})`,
  );
}

// (N6) a non-number is refused rather than carried: `"3"` and -1 are not counts.
for (const bad of ["3", -1, 1.5, NaN, null, {}] as const) {
  const why = outcomeProblem({ kind: "done", findings: bad }, "review");
  assert(
    typeof why === "string" && /non-negative integer/.test(why),
    `(N6) a bogus findings value is refused (${JSON.stringify(bad)}: ${String(why)})`,
  );
}

// (N7) absence is its own answer: no key, no complaint (every other step's outcome).
{
  assert(outcomeProblem({ kind: "done" }, "review") === undefined, "(N7) absent counts are fine");
  const built = buildOutcome({ kind: "done" }, "review") as unknown as Record<string, unknown>;
  assert(
    !("findings" in built) && !("proven" in built) && !("unproven" in built),
    "(N7) and nothing is invented for them",
  );
}

// (N8) the progress path holds the same ownership rule (a step cannot save counts before it decides).
{
  const ok = progressProblem({ findings: 2, proven: 1, unproven: 1 }, "review" as LeanState);
  assert(ok === undefined, `(N8) a review step may save its counts as progress (${String(ok)})`);
  const bad = progressProblem({ findings: 2 }, "publish" as LeanState);
  assert(typeof bad === "string", "(N8) a publish step may not");
}

process.exit(exit);

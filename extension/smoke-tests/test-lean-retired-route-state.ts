#!/usr/bin/env bun
/**
 * lean/state — a persisted run that holds a retired step is refused with the cause named.
 *
 * The frozen-test route's steps (specify, challenge, build, repair) no longer exist. A state file
 * recorded by that route must say so, and name the file to remove, rather than fail as a generic
 * "unknown state" that sends an operator hunting for a corrupted file.
 */

import { LeanStateError, assertRunFile } from "../src/lean/state.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function loadError(obj: unknown): string {
  try {
    assertRunFile(obj, ".pi/lean-state/7.json");
    return "";
  } catch (err) {
    return err instanceof LeanStateError ? err.message : `not a LeanStateError: ${String(err)}`;
  }
}

const RETIRED = /retired frozen-test route; remove \.pi\/lean-state\/7\.json and rerun/;

const base = {
  schema: 1,
  issue: 7,
  version: "test",
  baseSha: "0123456789abcdef0123456789abcdef01234567",
  branch: "b",
  models: {},
  counters: { buildAttempts: 0, reviewDone: false, ciFixUsed: false, draft: false },
};
const step = (state: string) => ({
  key: `${state}:1`,
  state,
  startedAt: 1,
  outcome: { kind: "ok" },
});

const persisted = loadError({ ...base, state: "specify", steps: [step("specify")] });
assert(
  RETIRED.test(persisted),
  `a step recorded by the retired route is named (got "${persisted}")`,
);

const current = loadError({ ...base, state: "build", steps: [] });
assert(RETIRED.test(current), `a run parked in a retired state is named (got "${current}")`);

// The six-lens and adversarial review is retired with its `verify` step. A run recorded by it holds a
// `verify` step, or a `review` step whose fix wave pushed (`fixed`), and must be refused with the cause
// named, the same way the frozen route's steps are.
const ORDINARY =
  /retired (six-lens|ordinary) review route; remove \.pi\/lean-state\/7\.json and rerun/;
const verified = loadError({ ...base, state: "publish", steps: [step("verify")] });
assert(
  ORDINARY.test(verified),
  `a verify step recorded by the retired review is named (got "${verified}")`,
);

const fixed = loadError({
  ...base,
  state: "verify",
  steps: [{ ...step("review"), outcome: { kind: "fixed" } }],
});
assert(
  ORDINARY.test(fixed),
  `a review fix wave recorded by the retired review is named (got "${fixed}")`,
);

// A `done` review that carries the six-lens tallies is the same retired record: the proof review's
// `done` carries neither, so a record that does is the old route's, whatever its kind says.
const tallied = (outcome: Record<string, unknown>) =>
  loadError({ ...base, state: "publish", steps: [{ ...step("review"), outcome }] });
assert(
  ORDINARY.test(tallied({ kind: "done", rounds: [{ CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 1 }] })),
  "a done review carrying round tallies is named as the retired review",
);
assert(
  ORDINARY.test(tallied({ kind: "done", waves: [] })),
  "a done review carrying fix waves is named as the retired review",
);
assert(
  !ORDINARY.test(tallied({ kind: "done" })),
  "a done review without tallies or waves is not the retired record",
);

// The retired review's own keys, written on any step, refuse the record by name: a `review` step whose
// outcome carries the tallies sub-object, and a step carrying the retired head pair on its own.
assert(
  ORDINARY.test(tallied({ kind: "done", review: { lanes: 6 } })),
  "a done review carrying the retired review sub-object is named as the retired review",
);
const onCi = (outcome: Record<string, unknown>) =>
  loadError({ ...base, state: "ci", steps: [{ ...step("ci"), outcome }] });
assert(
  ORDINARY.test(onCi({ kind: "red", reviewBound: { lanes: 6 } })),
  "a step carrying reviewBound alone is named as the retired review",
);
assert(
  ORDINARY.test(onCi({ kind: "red", preFixHead: "a".repeat(40) })),
  "a step carrying preFixHead alone is named as the retired review",
);
// The certificate the proof review writes lives under `directCertificate`, and a current done review
// carrying it loads: the refusal above does not reach a record of the route that is still live.
assert(
  loadError({
    ...base,
    state: "publish",
    steps: [
      { ...step("review"), outcome: { kind: "done", directCertificate: { head: "a".repeat(40) } } },
    ],
  }) === "",
  "a current done review carrying directCertificate still loads",
);

const unknown = loadError({ ...base, state: "bogus", steps: [] });
assert(
  unknown.includes("unknown state") && !RETIRED.test(unknown),
  `a state no route ever had keeps the generic error (got "${unknown}")`,
);

process.exit(exit);

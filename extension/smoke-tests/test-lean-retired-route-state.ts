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
  counters: { buildAttempts: 0, ciFixUsed: false, draft: false },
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

// The review step is retired: a run recorded by it holds a `review` or `verify` step, or a step carrying a
// key only the retired review wrote, and must be refused with the cause named and the one file to remove.
const REVIEW = /recorded by a review step the lean flow no longer runs; remove \.pi\/lean-state\/7\.json and rerun/;
const verified = loadError({ ...base, state: "publish", steps: [step("verify")] });
assert(REVIEW.test(verified), `a verify step recorded by the retired review is named (got "${verified}")`);

const reviewed = loadError({
  ...base,
  state: "publish",
  steps: [{ ...step("review"), outcome: { kind: "done" } }],
});
assert(REVIEW.test(reviewed), `a done review step is named as the retired review (got "${reviewed}")`);

const parked = loadError({ ...base, state: "review", steps: [] });
assert(REVIEW.test(parked), `a run parked in review is named as the retired review (got "${parked}")`);

const onCi = (outcome: Record<string, unknown>) =>
  loadError({ ...base, state: "ci", steps: [{ ...step("ci"), outcome }] });
assert(
  REVIEW.test(onCi({ kind: "red", reviewBound: { lanes: 6 } })),
  "a step carrying reviewBound alone is named as the retired review",
);
assert(
  REVIEW.test(onCi({ kind: "red", preFixHead: "a".repeat(40) })),
  "a step carrying preFixHead alone is named as the retired review",
);
assert(
  REVIEW.test(onCi({ kind: "done", directCertificate: { head: "a".repeat(40) } })),
  "a step carrying directCertificate is named as the retired review",
);
assert(
  loadError({ ...base, state: "publish", steps: [step("publish")] }) === "",
  "a current record with no review step still loads",
);

const unknown = loadError({ ...base, state: "bogus", steps: [] });
assert(
  unknown.includes("unknown state") && !RETIRED.test(unknown),
  `a state no route ever had keeps the generic error (got "${unknown}")`,
);

process.exit(exit);

/**
 * The rows that keep a corrupt `verify-heartbeat` out of the host's stall decision.
 *
 * `readState` returns the state file through an untyped cast, so
 * `validateDiscriminants` is the only runtime gate between a malformed beat and the
 * operator reading `verify-heartbeat · develop · -5s` as a live gate. The rows are
 * pure — one event shape in, a findings list out — so they need no state file, no
 * clock and no armed wiring, and they live apart from the file that owns the live
 * wiring (`test-verify-heartbeat-repeat.ts`) rather than filling it toward its
 * line cap.
 *
 * The first row is the shape the driver itself writes and must keep validating: a
 * table that only ever fails on the deliberate mutants proves the gate is reachable,
 * not that the shipped beat passes it.
 */

import { validateDiscriminants } from "../../src/workflow-state-validate.ts";
import { initialState } from "../../src/workflow-state.ts";

/** The command every beat in this file carries, matching its `verify-started`. */
const COMMAND = "bash scripts/verify.sh";
/** The origin the beat tables are stamped against. */
const STARTED_AT = 1_000_000_000_000;

/** One beat, with the named fields shaped wrong. */
function beat(over: Record<string, unknown> = {}) {
  return {
    kind: "verify-heartbeat",
    at: 3,
    step: "develop",
    command: COMMAND,
    elapsedSeconds: 300,
    ...over,
  };
}

/** A state file holding exactly one event, the way `readState` hands one back. */
function logOf(event: Record<string, unknown>) {
  return { ...initialState(2649, STARTED_AT), eventLog: [event] };
}

/** The validator's findings for one beat shape. */
export function beatFindings(over?: Record<string, unknown>): string[] {
  return validateDiscriminants(logOf(beat(over ?? {})) as unknown);
}

/** One field shaped wrong, and the label the row reports it under. */
export const BEAT_MALFORMATIONS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["a float elapsedSeconds", { elapsedSeconds: 300.5 }],
  ["a string elapsedSeconds", { elapsedSeconds: "300" }],
  ["a missing elapsedSeconds", { elapsedSeconds: undefined }],
  ["a negative elapsedSeconds", { elapsedSeconds: -5 }],
  ["a missing step", { step: undefined }],
  ["a non-string step", { step: 7 }],
  ["a missing command", { command: undefined }],
  ["a non-string command", { command: [] }],
  ["a missing at", { at: undefined }],
  ["an object at", { at: {} }],
];

/**
 * Run every validator row through the caller's `assert`, so the failures land in the
 * caller's own tally rather than a second exit code beside it.
 */
export function assertBeatValidation(assert: (cond: boolean, msg: string) => void): void {
  assert(
    beatFindings().length === 0,
    `validate: a real beat validates clean (${JSON.stringify(beatFindings())})`,
  );
  for (const [label, over] of BEAT_MALFORMATIONS) {
    const f = beatFindings(over);
    assert(f.length > 0, `validate: ${label} is reported, not rendered (${JSON.stringify(f)})`);
  }
  // A string `at` is legal — it is the shape the sibling events of this bracket
  // already accept — so the branch must not refuse it.
  assert(
    beatFindings({ at: "1700000000000" }).length === 0,
    "validate: a string `at` validates, as it does on the sibling events",
  );
  // A beat whose step names no real step is caught by the WorkStep check the
  // bracket's other events already share, not by a duplicate of it.
  assert(
    beatFindings({ step: "nonsense" }).some((f) => f.includes("step")),
    "validate: an unknown step still reads as an unknown step",
  );
}

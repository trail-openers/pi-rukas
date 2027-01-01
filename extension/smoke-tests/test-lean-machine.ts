#!/usr/bin/env bun
/**
 * lean/machine — the transition table, exhaustively.
 *
 * The engine and every future handler trust this one function, so the test is
 * a table test rather than a handful of anecdotes: it enumerates EVERY
 * (state, outcome kind) pair that `OUTCOME_KINDS` declares and asserts the
 * table has a rule for it, then enumerates a set of kinds the table must NOT
 * have a rule for and asserts `next()` refuses them. A handler that later
 * invents an outcome kind fails here, in the pair the author added, rather
 * than as a surprise at runtime.
 *
 * The second group is the part that actually bites: the attempt cap and the
 * draft flag. The cap is a loop guard, and a loop guard that is one comparison
 * off looks correct in every single-transition test — it only shows when a
 * run reaches the cap and does not stop, or stops one round early.
 */

import {
  EXIT_CODES,
  OUTCOME_KINDS,
  type OutcomeKind,
  UnlistedOutcome,
  exitCodeFor,
  hasTransition,
  next,
  outcomeKindsFor,
} from "../src/lean/machine.ts";
import {
  INITIAL_COUNTERS,
  type LeanRun,
  type LeanState,
  TERMINAL_STATES,
  isTerminal,
} from "../src/lean/state.ts";
import { REFUSED_PAIRS } from "./lib/lean-machine-edges.ts";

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

/**
 * The states the table routes FORWARD. After the `decline` split this is
 * exactly the registry's keys — no terminal state declares outcome kinds, so
 * the filter is now a tautology. It is deliberately kept: a future edit that
 * gave a terminal state a kind would fall out of the enumeration below and ship
 * a handler with no test, which is the failure this filter exists to catch.
 */
const HANDLER_STATES = (Object.keys(OUTCOME_KINDS) as LeanState[]).filter(
  (state) => !isTerminal(state),
);
// The registry has to stay a partition: every declared state is either routed
// forward or terminal, and a state that fell between the two would be silently
// skipped by the enumeration below — which is exactly how a handler can ship
// with no test at all.
assert(
  Object.keys(OUTCOME_KINDS).length ===
    HANDLER_STATES.length +
      Object.keys(OUTCOME_KINDS).filter((s) => isTerminal(s as LeanState)).length,
  "every declared state is either routed forward or terminal",
);

// ── every declared pair has a rule, and lands somewhere legal ──────────────

let pairs = 0;
for (const state of HANDLER_STATES) {
  for (const kind of outcomeKindsFor(state)) {
    pairs++;
    assert(hasTransition(state, kind), `${state} + ${kind} is in the table`);
    let moved: { state: LeanState } | undefined;
    let threw = false;
    try {
      moved = next(run(state), { kind });
    } catch {
      threw = true;
    }
    assert(!threw, `${state} + ${kind} does not throw`);
    // No self-edges. A rule that returns the state it was routed from is not a
    // transition — it is a loop the driver would run forever, and every
    // single-transition test in the world passes while it grinds. The engine's
    // step cap is the net under this, not the fix.
    assert(
      moved !== undefined && moved.state !== state,
      `${state} + ${kind} moves somewhere else (a self-edge is an infinite loop)`,
    );
    assert(
      moved !== undefined &&
        (isTerminal(moved.state) || Object.keys(OUTCOME_KINDS).includes(moved.state)),
      `${state} + ${kind} lands on a state that has handlers or ends the run`,
    );
  }
}
assert(
  // #2929 — `ready` gained the seeded adoption verdict (`adopted` → publish), so the registry is
  // eighteen pairs, not seventeen.
  pairs === 18,
  `all ${pairs} forward-routed pairs enumerated — the registry grew or shrank, check the spec`,
);

// ── `decline` is the report; `not-ready` is only its verdict ───────────────

// The two kinds the reporting step may return. Both land on the same terminal
// state with the same exit code, because the report never chooses the verdict:
// `ready + fail` did that one step earlier. The difference lives in the step
// log, and the engine test pins which reason each one leaves behind. Asserted
// here too, because a table edit that sent `report-failed` to `handback` would
// silently relabel a refusal (11) as a driver fault (10).
for (const kind of ["done", "report-failed"] as const) {
  const moved = next(run("decline"), { kind });
  assert(
    moved.state === "not-ready" && exitCodeFor(moved.state) === 11,
    `decline + ${kind} ends at the not-ready verdict (exit 11), never a handback`,
  );
}
for (const kind of ["ok", "green", "red"] as const) {
  let err: unknown;
  try {
    next(run("decline"), { kind });
  } catch (e) {
    err = e;
  }
  assert(
    err instanceof UnlistedOutcome,
    `decline + ${kind} is refused — the report declares only its two kinds`,
  );
}
for (const kind of ["done", "report-failed", "ok"] as const) {
  let err: unknown;
  try {
    next(run("not-ready"), { kind });
  } catch (e) {
    err = e;
  }
  assert(
    err instanceof UnlistedOutcome,
    `not-ready + ${kind} throws: it is an ordinary terminal state with no handler and nothing that routes`,
  );
}

// ── `land` has exactly one way in ──────────────────────────────────────────

// Not a style rule: `land` is the state that merges, so "did this run earn
// it" has to be answerable from the table alone. Enumerating every declared
// pair is the only way to know nothing else points at it.
{
  const intoLand: string[] = [];
  for (const state of HANDLER_STATES) {
    for (const kind of outcomeKindsFor(state)) {
      try {
        if (next(run(state), { kind }).state === "land") intoLand.push(`${state}+${kind}`);
      } catch {
        /* an unlisted pair cannot reach anything */
      }
    }
  }
  assert(
    intoLand.length === 1 && intoLand[0] === "ci+green",
    `land is entered only by ci + green (found: ${intoLand.join(", ") || "nothing"})`,
  );
}

// ── every terminal state has an exit code, and no non-terminal one does ───

assert(
  JSON.stringify(Object.keys(EXIT_CODES).sort()) ===
    JSON.stringify(["handed-back", "landed", "not-ready"]),
  "the machine table has exactly the three terminal keys",
);
assert(EXIT_CODES.landed === 0, "landed exits 0");
assert(EXIT_CODES["handed-back"] === 10, "handed-back exits 10");
assert(EXIT_CODES["not-ready"] === 11, "not-ready exits 11");
assert(
  exitCodeFor("landed") === 0 &&
    exitCodeFor("handed-back") === 10 &&
    exitCodeFor("not-ready") === 11,
  "exitCodeFor agrees with the table",
);
for (const state of HANDLER_STATES) {
  let threw = false;
  try {
    exitCodeFor(state);
  } catch {
    threw = true;
  }
  assert(threw, `${state} is not terminal, so it has no exit code`);
}
assert(
  TERMINAL_STATES.length === 3 && TERMINAL_STATES.every(isTerminal),
  "the three terminal states are the only ones",
);

// ── unlisted pairs are refused, not defaulted ──────────────────────────────
//
// The list is the declared registry's exact complement and lives beside
// `DECLINE_SOURCES` in `lib/lean-machine-edges.ts`, so an author adding a kind
// meets both halves in one place.
for (const [state, kind] of REFUSED_PAIRS) {
  assert(!hasTransition(state, kind), `${state} + ${kind} is refused by hasTransition`);
  let err: unknown;
  try {
    next(run(state), { kind });
  } catch (e) {
    err = e;
  }
  assert(
    err instanceof UnlistedOutcome,
    `${state} + ${kind} throws UnlistedOutcome, not a default`,
  );
}

// ── the named transitions, one assertion per edge in the spec ──────────────

assert(next(run("ready"), { kind: "ok" }).state === "direct", "ready ok → direct");
assert(next(run("ready"), { kind: "fail" }).state === "decline", "ready fail → decline");
// `infra` is the derivation's route: a model call that died or timed out is not a
// verdict on the issue, so the run hands back to the operator instead of posting a
// not-ready comment on the ticket.
assert(
  next(run("ready"), { kind: "infra" }).state === "handback",
  "ready infra → handback (a failed derivation is not the author's fault)",
);
// `setup` is the repository's fault: no reporting step runs, so nothing is posted on the issue.
assert(
  next(run("ready"), { kind: "setup" }).state === "handed-back",
  "ready setup → handed-back (no reporting step, nothing posted)",
);
assert(
  next(run("ready"), { kind: "no-spec" }).state === "decline",
  "ready no-spec → decline (the refusal is reported)",
);
// The direct step's three kinds: a delivered head goes to a draft publish, an
// empty attempt hands back as `direct-empty`, and an unprepared run hands back.
assert(
  next(run("direct"), { kind: "delivered" }).state === "publish",
  "direct delivered → publish",
);
assert(
  next(run("direct"), { kind: "fell-through" }).state === "handback",
  "direct fell-through → handback (direct-empty)",
);
assert(
  next(run("direct"), { kind: "no-runner" }).state === "handback",
  "direct no-runner → handback",
);
assert(
  next(run("publish"), { kind: "ok" }).state === "review",
  "publish ok → review for a run never reviewed",
);
assert(
  next(run("publish", { counters: { ...INITIAL_COUNTERS, reviewDone: true } }), { kind: "ok" })
    .state === "ci",
  "publish ok → ci once review has already run, so a CI fix round does not re-rehearse it",
);
// `done` reaches `ci` only with the landing switch on and a clean certificate (covered in
// test-lean-machine-review.ts); with neither, the run hands back, and it says why.
assert(next(run("review"), { kind: "done" }).state === "handback", "review done without landing → handback");
assert(
  next(run("review"), { kind: "done" }).counters.reviewDone === true,
  "review done sets reviewDone",
);
// A review that ran a fix round has PUSHED and the two kinds that say so —
// `fixed` re-verifies, `done` ships — are asserted as a PAIR, together with the
// claim that they are the step's only two, in their own file:
// `test-lean-machine-review.ts`. Split for the 500-line gate (AGENTS.md §12).
assert(next(run("ci"), { kind: "green" }).state === "land", "ci green → land");
assert(next(run("land"), { kind: "merged" }).state === "landed", "land merged → landed");
assert(next(run("land"), { kind: "refused" }).state === "handback", "land refused → handback");
assert(
  next(run("handback"), { kind: "done" }).state === "handed-back",
  "handback done → handed-back",
);

// ── who may reach the refusal, and who may not ────────────────────
//
// That claim is a graph property, so it lives in its own walker:
// `test-lean-machine-refusal.ts`. This file pins single transitions; that one
// enumerates every declared pair across every counter combination and asserts
// the source set of `decline` and the absence of any direct edge into
// `not-ready`. Split for the 500-line gate (AGENTS.md §12).

// `next` never mutates the run it was given.
const pristine = run("direct", { counters: { ...INITIAL_COUNTERS } });
const snapshot = JSON.stringify(pristine);
next(pristine, { kind: "delivered" });
assert(JSON.stringify(pristine) === snapshot, "next() does not mutate its run");

// The typed kind union is inhabited: this compiles only if the registry types
// match the strings the table routes on.
const typed: OutcomeKind<"direct">[] = ["delivered", "fell-through", "no-runner"];
assert(typed.length === 3, "the kind union for direct is exactly its three kinds");

process.exit(exit);

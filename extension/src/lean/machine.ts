import { leanDirectLandEnabled } from "../lean-direct-land-switch.ts";
import { certifiedHead } from "../lean-direct-land.ts";
import { isDirectOnlyRun, leanDirectReviewEnabled } from "../lean-direct-review-switch.ts";
import { isUnprepared } from "../lean-unprepared.ts";
/**
 * lean/machine — the whole transition table, in one pure function.
 *
 * `next(run, outcome)` is the only place a run decides where it goes. No clock, no I/O, no randomness: the
 * same pair always returns the same answer, which is what lets the step log be the record of a run. Every
 * (state, kind) pair a handler may return is listed here; `test-lean-machine.ts` enumerates them and fails on
 * any pair the table misses.
 *
 * Loop guards, all counters in the run so a resumed run sees the same caps: `buildAttempts` caps direct
 * rounds DISPATCHED (billed on entering `direct`, never leaving); `reviewDone` makes the review step run at
 * most once.
 */
import type { LeanRun, LeanState, Outcome } from "./state.ts";
import { type Transition, to, viaBuild } from "./transitions.ts";

/** Outcome kinds per state. The handler for a state may return only these; the pair enumeration in
 * `test-lean-machine.ts` asserts each entry equals the registry's set. */
export const OUTCOME_KINDS = {
  // `infra` is `ready`'s only route to `handback` that is not the author's fault:
  // in `derive` intake mode the contract comes from a model call, and a call that
  // died, timed out or came back unparsable is a retryable handback — not a
  // comment on the issue telling someone their ticket is unready. `setup` (the repository's fault,
  // `ready-setup.ts`) ends the run unreported; `no-spec` (no block, none derived) is reported.
  ready: ["ok", "fail", "infra", "setup", "no-spec"],
  // `fell-through` is an empty direct attempt: it hands back as `direct-empty`.
  // `no-runner` is `fell-through` on an unprepared run: the direct step has no runner there (`lean-unprepared.ts`).
  direct: ["delivered", "fell-through", "no-runner"],
  verify: ["green", "red"],
  publish: ["ok"],
  // Two kinds; the difference is whether the step moved the head. `done` pushed nothing, so `ci` runs;
  // `fixed` integrated commits that `integrate` PUSHES, so a `fixed` run goes back through `verify`. Both
  // set `reviewDone`, which the re-verification arm needs.
  review: ["done", "fixed"],
  ci: ["green", "red"],
  land: ["merged", "refused"],
  handback: ["done"],
  // The report of a refusal — a step, not a verdict. Both kinds land on terminal `not-ready` (exit 11).
  decline: ["done", "report-failed"],
} as const satisfies Partial<Record<LeanState, readonly string[]>>;

export type OutcomeKind<S extends keyof typeof OUTCOME_KINDS> = (typeof OUTCOME_KINDS)[S][number];

/** The states a run can be driven through: exactly the states with a handler. */
export const HANDLER_STATES = Object.keys(OUTCOME_KINDS) as (keyof typeof OUTCOME_KINDS)[];

/** What a run exits with. Chosen so a shell can branch on it without parsing. */
export const EXIT_CODES: Readonly<Record<string, number>> = Object.freeze({
  landed: 0,
  "handed-back": 10,
  "not-ready": 11,
});

/** The exit code for a terminal state. Throws on a non-terminal one. */
export function exitCodeFor(state: LeanState): number {
  const code = EXIT_CODES[state];
  if (code === undefined) throw new Error(`exitCodeFor: ${state} is not terminal`);
  return code;
}

/** How many build rounds a run gets before it ships a draft instead. */
export const MAX_BUILD_ATTEMPTS = 3;

/** The `decline` kind that says the comment did not reach the forge. */
export const REPORT_FAILED_KIND = "report-failed";

/** Is this pair in the table? `next()` throws on a pair it does not have, so ask first. */
export function hasTransition(state: LeanState, kind: string): boolean {
  const kinds = (OUTCOME_KINDS as Partial<Record<LeanState, readonly string[]>>)[state];
  return kinds?.includes(kind) ?? false;
}

/** The kinds a state's handler may return. Empty for terminal states. */
export function outcomeKindsFor(state: LeanState): readonly string[] {
  return (OUTCOME_KINDS as Partial<Record<LeanState, readonly string[]>>)[state] ?? [];
}

/**
 * The table. One branch per state, one case per legal kind. `run` is read, never mutated; a terminal state
 * has no case at all, and `next()` refusing one is a bug in a caller.
 */
export function next(run: LeanRun, outcome: Outcome): Transition {
  const c = run.counters;
  switch (run.state) {
    case "ready":
      switch (outcome.kind) {
        case "ok":
          // The direct step is the only route, and this edge DISPATCHES its first round, so it bills it.
          return viaBuild(run, "direct");
        case "fail":
          // The verdict is `not-ready`; `decline` is how the run says it.
          return to(run, "decline");
        case "infra":
          // A derivation could not be completed. The issue is not at fault, so the
          // run says so on the operator's channel instead of on the ticket.
          return to(run, "handback");
        case "setup":
          // The repository cannot run lean: straight to `handed-back` (exit 10), no comment on an issue that
          // is not at fault, and a host falls back on `failure.kind: "setup"`.
          return to(run, "handed-back");
        case "no-spec":
          // A ticket lean will not take, said on the ticket: nobody watches a headless run.
          return to(run, "decline");
      }
      break;

    case "direct":
      // `publish` is the only way to `review`, and the DRAFT marker ships with it.
      if (outcome.kind === "delivered") return to(run, "publish", { draft: true });
      // An attempt that kept nothing hands back as `direct-empty`; there is no other route to fall into.
      if (outcome.kind === "fell-through") return to(run, "handback");
      if (outcome.kind === "no-runner") return to(run, "handback");
      break;

    case "verify":
      switch (outcome.kind) {
        case "green":
          // Green is the only verdict that clears the red marker.
          return to(run, "publish", { draft: false });
        case "red":
          // The run's own gate judged the head red: hand back, there is no rebuild.
          return to(run, "handback");
      }
      break;

    case "publish":
      // Publish is reached twice on two routes: `review + fixed` re-verifies and re-publishes the
      // head the review's own integrate pushed, and a CI fix round publishes a fixer's newer head,
      // whose re-verification is `ci`'s job.
      if (outcome.kind === "ok") return to(run, c.reviewDone ? "ci" : "review");
      break;

    case "review":
      // A delivered direct head has no verified head for `ci`/`land` to stand on, and `verify` holds
      // no frozen contract to run: the run reports what review judged, as a draft. The one exception is
      // a head whose certificate is clean, with `PI_ENSEMBLE_LEAN_DIRECT_LAND` on: it goes on to `ci`.
      // Asked of the record first: a switch turned off since must not send an unprepared run to `ci`.
      if (isUnprepared(run.steps)) return to(run, "handback", { reviewDone: true });
      if (
        leanDirectReviewEnabled() &&
        isDirectOnlyRun(run.steps) &&
        !(leanDirectLandEnabled() && certifiedHead(outcome) !== undefined)
      )
        return to(run, "handback", { reviewDone: true });
      if (outcome.kind === "done") return to(run, "ci", { reviewDone: true });
      if (outcome.kind === "fixed") return to(run, "verify", { reviewDone: true });
      break;

    case "ci":
      switch (outcome.kind) {
        case "green":
          // The only edge into `land`. The other half of the claim — the log's newest `verify` must be
          // green — is not expressible here; `apply()` refuses the arrival when the record says otherwise.
          return to(run, "land");
        case "red":
          // The run's own CI judged the head red: hand back, there is no rebuild.
          return to(run, "handback");
      }
      break;

    case "land":
      // `land` is entered by exactly one edge, which is a property of the table rather than an arrival flag.
      switch (outcome.kind) {
        case "merged":
          return to(run, "landed");
        case "refused":
          return to(run, "handback");
      }
      break;

    case "handback":
      if (outcome.kind === "done") return to(run, "handed-back");
      break;

    case "decline":
      // Neither kind may route to `handback`: that would relabel a refusal to build (11) as a driver
      // fault (10).
      if (outcome.kind === "done" || outcome.kind === REPORT_FAILED_KIND)
        return to(run, "not-ready");
      break;

    // Terminal: the run has ended, so nothing routes on its outcome.
    case "landed":
    case "handed-back":
    case "not-ready":
      break;
  }
  throw new UnlistedOutcome(run.state, outcome.kind);
}

/** An outcome kind its state does not declare. A handler bug, not a run failure. */
export class UnlistedOutcome extends Error {
  override readonly name = "UnlistedOutcome";
  constructor(
    readonly state: LeanState,
    readonly kind: string,
  ) {
    super(`no transition for ${state} + ${JSON.stringify(kind)}`);
  }
}

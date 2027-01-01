import { attemptsOf } from "../lean-direct-attempts-ready.ts";
import { leanDirectLandEnabled } from "../lean-direct-land-switch.ts";
import { certifiedHead } from "../lean-direct-land.ts";
import { isDirectOnlyRun } from "../lean-direct-review-switch.ts";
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
 * rounds DISPATCHED (billed on entering `direct`, never leaving); `reviewDone` keeps publish from
 * re-entering review after a completed review, and a proof repair clears it for the new head.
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
  ready: ["ok", "fail", "infra", "setup", "no-spec", "adopted"],
  // `fell-through` is an empty direct attempt: it hands back as `direct-empty`.
  // `no-runner` is `fell-through` on an unprepared run: the direct step has no runner there (`lean-unprepared.ts`).
  direct: ["delivered", "fell-through", "no-runner"],
  publish: ["ok"],
  // `done` is the proof review's only verdict. It sets `reviewDone`, which `publish` reads to go to `ci`.
  review: ["done"],
  ci: ["green", "red"],
  land: ["merged", "refused"],
  handback: ["done"],
  // The report of a refusal — a step, not a verdict. Both kinds land on terminal `not-ready` (exit 11).
  decline: ["done", "report-failed"],
} as const satisfies Partial<Record<LeanState, readonly string[]>>;

export type OutcomeKind<S extends keyof typeof OUTCOME_KINDS> = (typeof OUTCOME_KINDS)[S][number];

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
export const MAX_BUILD_ATTEMPTS = 4;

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

/** May this run buy one more repair (or its test round) of its delivered head? */
export function mayRepair(run: LeanRun): boolean {
  return (
    leanDirectLandEnabled() &&
    !isUnprepared(run.steps) &&
    isDirectOnlyRun(run.steps) &&
    attemptsOf(run.steps) === undefined &&
    run.counters.buildAttempts < MAX_BUILD_ATTEMPTS
  );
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
        case "adopted":
          // #2929 — the seeded direct outcome. The verb's entry check resolved the head and
          // checked it against the base before the record existed, so `ready` answers with the
          // head itself and the walk enters at `review`'s doorstep: `publish`, with the red draft
          // marker a delivered head ships under. Billed as NOTHING: no developer went on the
          // wire, and the step that could reset the adopted bytes away (`direct`) is never
          // reached — an adoption that fell into `direct` would lose the work it came to save.
          return to(run, "publish", { draft: true });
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

    case "publish":
      // Publish is reached once per round: from `direct` before review, and from a CI fix round after it.
      // A run of the `attempts` mode has no review: its head was cross-checked, and `ci` is what is left.
      if (outcome.kind === "ok")
        return to(run, c.reviewDone || attemptsOf(run.steps) !== undefined ? "ci" : "review");
      break;

    case "review": {
      // The review judges a delivered direct head, which no `verify` gate ever certified. The run reports
      // what review judged, as a draft, unless its certificate is clean and `PI_ENSEMBLE_LEAN_DIRECT_LAND`
      // is on: then it goes on to `ci`. Asked of the record first: a switch turned off since must not send
      // an unprepared run to `ci`. An outcome kind the step does not declare falls through to the refusal
      // below, not to a default route.
      if (outcome.kind !== "done") break;
      // `proofBlocking` is written only with the switch on, for a certificate withheld by proven findings
      // (a red gate may stand beside them), so a run recorded before the repair round existed keeps the
      // route its log holds. Each repair is a build round: `MAX_BUILD_ATTEMPTS` ends them.
      if (outcome.proofBlocking !== undefined && mayRepair(run))
        return viaBuild(run, "direct", undefined, { reviewDone: false });
      // The test round is a build round like a repair; its PR was not marked ready, so it never goes to `ci`.
      if (outcome.directTestRound !== undefined)
        return mayRepair(run)
          ? viaBuild(run, "direct", undefined, { reviewDone: false })
          : to(run, "handback", { reviewDone: true });
      if (isUnprepared(run.steps)) return to(run, "handback", { reviewDone: true });
      if (!(leanDirectLandEnabled() && certifiedHead(outcome) !== undefined))
        return to(run, "handback", { reviewDone: true });
      return to(run, "ci", { reviewDone: true });
    }

    case "ci":
      switch (outcome.kind) {
        case "green":
          // The only edge into `land`. The certificate's clean read is asked by `land`, not here.
          // A run of the `attempts` mode reports its verdict and never merges.
          return to(run, attemptsOf(run.steps) === undefined ? "land" : "handback");
        case "red":
          // A check that failed twice at the head buys a repair, as a proven finding does, and by the same
          // count. `ciFailed` is written since that route exists, so an older log keeps its handback.
          if (outcome.ciFailed === true && mayRepair(run))
            return viaBuild(run, "direct", undefined, { reviewDone: false });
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

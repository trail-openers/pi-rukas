/**
 * work-driver-fixer-bound — WHICH clock armed a fixer's bound, said once and
 * carried to every surface that has to explain the kill (#1798).
 *
 * A lens-fix developer killed at its own bound used to cap as
 * `step-failed:lens-fix` with cause `environment` — "clear the environment
 * fault the evidence names (the provider, the host or the deadline)". Measured
 * on three field cycles (v0.14.27): in every one the child was still producing
 * output seconds before the kill, nothing in the environment had failed, and
 * the bound that fired was pi-rukas's own (`PI_ENSEMBLE_LENS_FIX_BOUND_MS`
 * twice at 45 min, the caller's cycle deadline once). The advice sent the
 * operator to restart the cycle and burn the same hours again, and named a
 * pi-rukas default as if it were the host's clock.
 *
 * The facts existed and were thrown away. `reviewFixDispatchBoundMs` resolves
 * the bound — its own ceiling, the review wall clock, or the caller's deadline
 * — traces it, and returns a NUMBER. Nothing downstream could tell a fixer
 * killed at its 45-minute ceiling from one killed by the 90-minute review clock
 * or by the spawn backstop, so the generic cause table answered `environment`
 * for all three.
 *
 * This module is the single place that names those clocks: the source union,
 * the env knob each one is set by, the minutes the bound ran for, and the
 * operator sentence for the park. A leaf: no value imports from the driver, so
 * the budget module, the completion-event builder and the cause classifier can
 * all read it without a cycle.
 */

/**
 * Which clock armed a fixer dispatch. Exactly one value is recorded per armed
 * dispatch, at the moment the bound is resolved:
 *
 *  - `fixer-bound` — the fixer's own ceiling (`PI_ENSEMBLE_LENS_FIX_BOUND_MS`),
 *    i.e. the loop budget left MORE than that and the ceiling won;
 *  - `review-clock` — the review loop's wall clock left less than the ceiling,
 *    so `PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS` set the bound;
 *  - `cycle-deadline` — the caller's whole-cycle deadline clamped what both
 *    above resolved to (`clampToCycleDeadline` in the spawn layer).
 */
export type FixerBoundSource = "fixer-bound" | "review-clock" | "cycle-deadline";

/**
 * The closed set above, as a tuple — the runtime gate for the type. The state
 * file is read through an untyped cast, so `validateDiscriminants` needs the
 * VALUES, not the type, to refuse a source no clock produced (#533).
 * Compile-checked against the union above, so adding a source without adding it
 * here fails `tsc` rather than turning into a state file the validator rejects.
 */
export const FIXER_BOUND_SOURCES = ["fixer-bound", "review-clock", "cycle-deadline"] as const;
const _fixerBoundSourceExhaustive: [FixerBoundSource] extends [(typeof FIXER_BOUND_SOURCES)[number]]
  ? true
  : FixerBoundSource = true;
void _fixerBoundSourceExhaustive;

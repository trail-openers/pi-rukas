/** Shared run context for the direct head's telemetry gate. */
export interface DirectRun {
  branch: string;
  baseSha: string;
  /** The host's cycle deadline, or `undefined` when the run has none: every gate leg is clamped to
   *  it. Required, so a caller cannot drop the clamp by leaving it out. */
  deadlineMs: number | undefined;
  /** The derived contract, when the run has one — read by the spec accessor the criteria come from. */
  derivedSpec?: import("./lean/state-derived-spec.ts").DerivedSpec;
  /** The run is unprepared (`lean-unprepared.ts`): the gate's one leg is the roster, by a detected command. */
  notConfigured?: boolean;
}

/** The slice of the run the gate reads: where the repo is, and which commit the run owns. */
export interface DirectVerifyCtx {
  repoRoot: string;
  issue: number;
  run: DirectRun;
  /** The run's clock; the deadline is read against it. */
  now: () => number;
  /** Room the gate leaves before the deadline on top of the handoff allowance: `directGateReserveMs`
   *  in `direct`, 0 for a gate already inside review (the adoption's). */
  reserveMs: number;
}

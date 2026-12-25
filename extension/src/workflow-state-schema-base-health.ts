/**
 * workflow-state-schema-base-health — #1765: the state record of the branch
 * step's pre-develop base probe, the repo-level cache it feeds, and the rules
 * for reading either back.
 *
 * Its own module for the same reason the other schema slices are:
 * `workflow-state-schema.ts` sits at the 500-line cap AGENTS.md §12 enforces,
 * and a probe record is not a PipelineState concern anyone else has to hold in
 * their head while reading it. The rule the record serves — green cached
 * across cycles, red never — lives in `work-driver-verify-base-health.ts`.
 *
 * The READ rules (`baseHealthKey`, `matchingVerdict`) live here rather than
 * beside the probe because BOTH seams need them: the probe consults them
 * before it pays for a suite run, and the develop gate's post-failure
 * comparison consults them before it reuses a verdict the cycle already holds.
 * Two modules that read one record and import each other to do it is how one
 * of them stops loading; a shared schema leaf is the shape that keeps the
 * dependency running one way (probe → baseline → schema).
 */

/** The suite tier's bound in ms, as the probe key records it. */
type TierBoundMs = number;

/**
 * The probe's verdict, as it lands on `pipelineState.baseHealthProbe` and, when
 * it is green, in the repo-level cache file. Optional on both: absent means
 * this cycle never probed, which the gate treats as "no opinion", never as
 * "the base is fine".
 *
 * No timestamp: a green is trusted for as long as its key matches, and the
 * reasoning for that (an immutable commit; the develop gate still judges the
 * change) is in `work-driver-verify-base-health.ts`.
 */
export interface BaseHealthVerdict {
  status: "green" | "red" | "unknown";
  baseSha: string;
  command: string;
  tierBoundMs: TierBoundMs;
  /** Why a probe established nothing (worktree add failed, missing deps). */
  reason?: string;
  /**
   * #1765 lens round 1 — the RED was earned by a run the gate KILLED at its
   * bound, the `red-timed-out` arm. It says nothing about which test broke; it
   * says the gate cannot finish inside the bound on this host. The branch
   * probe's own park never reads it (it holds the arm it just earned), but the
   * develop gate's reuse does: re-deriving a plain `red` from a record whose
   * probe timed out would hand back a colour whose evidence the record never
   * held, and the message would tell an operator to go fix a test.
   */
  timedOut?: true;
  /**
   * #1826 — the SECOND base run, recorded only for a RED whose confirmation was
   * paid for. Its presence is not decoration: the whole-command probe may call
   * the base red only after two runs of the same command on two fresh checkouts
   * agree, and this is the one field that says which colour that second run
   * reached (`green`, `red-timed-out`, …). A confirmed red carries `"red"`; a
   * red whose confirmation came back green carries `"green"`, which is the
   * record of a FLAKY base rather than a verdict on the change.
   *
   * Absent means the record states nothing about a second run, and #1826 reads
   * that as "not confirmed": a red written by an older build (or by a probe that
   * never ran the confirmation) is not reused as a confirmed red.
   */
  secondRun?: "green" | "red" | "red-timed-out" | "unknown";
}

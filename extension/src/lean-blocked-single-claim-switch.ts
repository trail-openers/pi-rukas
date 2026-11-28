/**
 * The ONE reader of the switch that invites a build child to report a SINGLE frozen test as wrong.
 *
 * On, the builder's instructions and the `report_blocked` tool text name two claim shapes: frozen tests that
 * cannot all pass together, and one frozen test the builder believes is wrong or cannot be satisfied for a
 * reason the problem statement contradicts. Off, both texts are the bytes of the release that named only the
 * first shape. The driver's proof is the same either way — it re-runs the named files itself and honours the
 * claim only on a red it watched — so this knob widens what a child is invited to say, never what is believed.
 *
 * Read at CALL time, in the two processes that render the texts — the parent builds the prompt, the child
 * loads the companion — and carried to the child by the dispatch site that loads the companion
 * (`lean/build-dispatch.ts`), which stamps the parent's own reading onto that child's environment. A child's
 * env is built by the spawn site from the parent's environment plus the dispatch's own additions, so the stamp
 * is where a per-dispatch decision belongs: it travels with the dispatch, and a child always answers like the
 * process that dispatched it.
 *
 * Lives directly under `src/` rather than under `src/lean/`: it is a run-wide knob like the sibling
 * `lean-oracle-repair-switch.ts`, and the lean line cap counts only what lives in the engine directory.
 */

/** The child argv flag that carries the choice to the companion that registers the tool. */
export const BLOCKED_SINGLE_CLAIM_FLAG = "--blocked-single-claim";

/** The companion's environment key: what the dispatch site stamps for the child that loads the companion. */
export const BLOCKED_SINGLE_CLAIM_ENV = "PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM";

/** Whether the builder is invited to report a single frozen test as wrong, in this process. */
export function leanBuildBlockedSingleClaimEnabled(): boolean {
  return process.env[BLOCKED_SINGLE_CLAIM_ENV] !== "0";
}

/** The env entry the dispatch site adds to one build child: the parent's own reading, verbatim. */
export function blockedSingleClaimChildEnv(enabled: boolean): Record<string, string> {
  return { [BLOCKED_SINGLE_CLAIM_ENV]: enabled ? "1" : "0" };
}

/**
 * The env entry to hand the build child whose companion registers `report_blocked`: this process's own
 * reading. The companion renders its wording in the CHILD, so the dispatch site that loads it stamps the
 * value itself and the choice travels with that dispatch.
 */
export function buildChildClaimEnv(): Record<string, string> {
  return blockedSingleClaimChildEnv(leanBuildBlockedSingleClaimEnabled());
}

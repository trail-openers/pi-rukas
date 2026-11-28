/**
 * lean-direct-first-switch — the ONE reader of the switch that lets a lean run try one plain
 * build attempt before `specify` freezes any tests.
 *
 * On, a run whose contract holds a `verify: "test"` criterion makes ONE direct attempt straight
 * from the problem statement and the criteria text: the seat sees no frozen tests and no
 * `report_blocked` valve, and a fold that keeps at least one file makes that head the delivered
 * head. Off, the run is the release that went `ready` → `specify` first: no `direct` row, no
 * stamp on the record, and every prompt, record and PR body byte for byte what that release wrote
 * (`fixtures/lean-state/direct-first-off-2676.json`, compared by
 * `test-lean-direct-first-off-arm.ts`). Only the literal `"0"` turns it off; anything else, empty
 * included, is the shipped default, so an accidental empty value never silently disables a mode.
 *
 * Read ONCE, at run creation, and stamped on the run only when on — the `oracleRepair` precedent —
 * so a resume answers like the process that started it and a run is judged by the rules it began
 * under. The machine decides from the stamp, never from this function at call time.
 *
 * Lives directly under `src/` rather than under `src/lean/`: it is a run-wide knob like the sibling
 * `lean-oracle-repair-switch.ts`, and the lean line cap counts only what lives in the engine directory.
 */

/** Whether a run may make its direct attempt before any test is frozen. */
export function leanDirectFirstEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_FIRST !== "0";
}

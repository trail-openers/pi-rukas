/**
 * lean/project-roster-switch — the ONE reader of the tier-location comparison.
 *
 * The rule it gates lives in `verify-roster.ts`. Only the literal `"0"` takes it out, read at CALL
 * time.
 */
/** Whether the roster may charge a tier's failing line by the LOCATION of the test it names (what
 *  `testIdOf` leaves before `::`) rather than its exact label alone. Only `"0"` takes it out. */
export function leanRosterTierLocationEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_ROSTER_TIER_LOCATION !== "0";
}

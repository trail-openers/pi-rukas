/**
 * lean-direct-brief-edges-switch — the ONE reader of the experiment switch that swaps two sentences
 * of the direct seat's brief (`lean-direct-prompt.ts`).
 *
 * On (`"1"` only), the brief asks the developer to handle every case and error path the issue
 * describes or implies instead of forbidding guards for states that "cannot occur", and presents the
 * issue text as the primary statement of what is wanted with the criteria as its summary. Off (the
 * default, and every other value), the brief is the release's, byte for byte
 * (`smoke-tests/fixtures/lean-direct/direct-prompt-brief-edges-off.txt`).
 *
 * An experiment switch: default off so an A/B arm can set it per run without moving the other arm.
 * Read when the brief is built; it changes prompt text only, never the machine or the record.
 */

/** Whether the direct seat's brief asks for edge cases and leads with the issue text. */
export function leanDirectBriefEdgesEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_BRIEF_EDGES === "1";
}

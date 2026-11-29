/**
 * lean-direct-complete-fix-switch — the ONE reader of the switch that gives the direct seat its
 * complete-fix brief.
 *
 * On (the shipped default), the direct attempt's brief asks for a complete fix of the problem
 * statement and every criterion, and lets the seat write and run tests of its own to check that
 * fix. Its test files are still reverted by the fold (`lean-direct-fold.ts`), so the delivered head
 * stays source only. Off (`"0"`), the brief is the previous release's "smallest change, no test
 * file" brief, byte for byte (`smoke-tests/fixtures/lean-direct/direct-prompt-off-arm.txt`).
 *
 * Only the literal `"0"` turns it off; anything else, empty included, is the shipped default. Read
 * when the brief is built: it changes prompt text only, never the machine or the record.
 *
 * Lives directly under `src/`, beside `lean-direct-first-switch.ts`: a direct-seat knob, outside
 * the engine directory the lean line cap counts.
 */

/** Whether the direct seat gets the complete-fix, self-testing brief. */
export function leanDirectCompleteFixEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX !== "0";
}

/**
 * work-driver-verify-shared — #1647: the one contract the selected verify's
 * modules share, in a leaf with no imports of its own.
 *
 * The selector, the attribution wrapper, the ci tier, the develop plan and the
 * always-run predicate each need the same three things: which file names are
 * safe to spell in a shell command, which smoke tests run offline (`-live.ts`
 * spawns real Pi children and never does), and the shape of the attribution a
 * cycle records. Each had its own copy and they drifted; they live here.
 */

/** A smoke test the offline develop and ci tiers may run: `test-*.ts`, never `-live.ts`. */
export function isOfflineTest(rel: string): boolean {
  return /^smoke-tests\/test-[^/]+\.ts$/.test(rel) && !/-live\.ts$/.test(rel);
}

/** What a cycle's selected verify let through without blocking (#1647). */
export interface VerifyAttributionRecord {
  /** Tests that failed once and passed on the rerun. */
  flaky: string[];
  /** Tests that failed twice and are red on the base commit as well. */
  baselineRed: string[];
}

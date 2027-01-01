import type { FailureAccessor } from "./failure-accessor.ts";
/**
 * Issue #2787 — the pass/fail exit convention shared by every forge-isolation canary
 * file, so the split files report the same way the single canary did.
 *
 * The canary is one `assert` per row and a process exit: a row that fails prints `✗`
 * with its diagnostic and the file exits 1, an all-green run prints one summary line and
 * exits 0. That convention is what the loop's `FAILED:` names and the timing ceiling read,
 * so it has to be identical in each file — a file that swallowed a failure would be the
 * one canary shape that reads as clean. `runCanary` owns it, and every file also calls
 * `cleanupScratch` on the way out so a canary never exits with its mutants beside the
 * shipped libraries.
 *
 * The exit carries one cheap uniqueness row, asserted identically in every file. The
 * canary files run CONCURRENTLY in one pool and their mutants sit in `lib/` under fixed
 * names that cannot move to a temp dir (the loop resolves them by `dirname BASH_SOURCE`),
 * so the only thing separating two processes' scratch is the name: `scratchTag()` must
 * carry this process's pid, and the sweep in `cleanupScratch()` is confined to it. A file
 * whose tag did not name its pid could delete a sibling's running mutants, and the row
 * below is the one place that claim is checked rather than argued.
 */
import { canaryTag, cleanupScratch, scratchTag } from "./forge-isolation-harness.ts";

export interface Canary {
  assert: (cond: boolean, msg: string) => void;
  finish: FailureAccessor<never>;
}

/** A fresh canary: an `assert` that accumulates a failure, and the exit that reports it. */
export function createCanary(): Canary {
  let failed = false;
  const assert = (cond: boolean, msg: string): void => {
    if (cond) {
      console.log(`✓ ${msg}`);
      return;
    }
    console.error(`✗ ${msg}`);
    failed = true;
  };
  return {
    assert,
    finish: (() => {
      const tag = scratchTag();
      // Two live processes never share a pid, and every scratch name this file writes
      // ends in `${pid}-${fileTag}`; a tag missing either half would put two canary
      // files on the same path, or let one sweep the other's mutants out from under it.
      assert(
        tag === `${process.pid}-${canaryTag()}` &&
          tag.includes(String(process.pid)) &&
          canaryTag().length > 0,
        `uniqueness: this file's scratch tag names its pid and its per-file tag, so no concurrent canary can share or sweep its mutants (got ${JSON.stringify(tag)})`,
      );
      console.log(failed ? "\nFAILED" : "\nAll #2787 forge-isolation checks passed.");
      // Why the mutants are removed explicitly: documented on `cleanupScratch`.
      cleanupScratch();
      return process.exit(failed ? 1 : 0);
    }) as FailureAccessor<never>,
  };
}

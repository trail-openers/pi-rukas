/**
 * lib/lean-proof-check-read-spy — the bound-end arm's check-file read, made observable.
 *
 * `keepBoundEndFindings` reads the ended reviewer's check files through `readChecks`, which is a
 * synchronous `readFileSync` inside `lean-direct-proof-review-tree.ts`: the step's injected
 * executor never sees it and the spawner is on the other side of the child's death. A row that
 * wants to assert "at most the cap of check files was read" therefore has to watch the seam
 * itself. This module is that seam, spied: `mock.module` swaps the tree module's `readChecks` for
 * a forwarder that records the paths it was handed, and every other export of the module keeps
 * its real implementation (re-exported from the real module, which is read BEFORE the mock is
 * installed so the mock cannot shadow it).
 *
 * Imported for its side effect at the top of `test-lean-proof-seat-bound.ts`, before the arm's own
 * module is first imported — after that, the arm holds the real function and the spy records
 * nothing.
 */
import { mock } from "bun:test";
// Resolved before `mock.module` runs, so the forwarding below reaches the real implementation.
import * as TREE from "../../src/lean-direct-proof-review-tree.ts";

const real = TREE.readChecks;

/** The `rels` of every `readChecks` call since the last reset. */
let calls: string[][] = [];

mock.module("../../src/lean-direct-proof-review-tree.ts", () => ({
  ...TREE,
  readChecks: (root: string, rels: readonly string[]) => {
    calls.push([...rels]);
    return real(root, rels);
  },
}));

export const spy = {
  /** The check paths the arm asked `readChecks` for, per call. */
  calls: (): string[][] => calls,
  reset: (): void => {
    calls = [];
  },
};

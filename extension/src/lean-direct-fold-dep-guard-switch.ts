/**
 * lean-direct-fold-dep-guard-switch — the ONE reader of `PI_ENSEMBLE_LEAN_DIRECT_FOLD_DEP_GUARD`:
 * whether the direct fold refuses a remainder whose kept files reference paths the fold reverted
 * (#2987).
 *
 * On (the shipped default), after the fold commits the kept bytes the step reference-scans them
 * against the reverted list; a hit fails the fold the way any other fold failure does — the tree
 * resets and the run falls through to the spec route rather than delivering a head that cannot
 * work. Off (`"0"`), the fold delivers the remainder unscanned, the pre-guard behaviour.
 *
 * Only the literal `"0"` takes it out; anything else, empty included, is the shipped default. Read
 * per fold. The rule itself is `directRevertedReferenceHits` in `lean-direct-fold.ts`.
 */

/** Whether the direct fold scans kept files for references to reverted paths. */
export function leanDirectFoldDepGuardEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_FOLD_DEP_GUARD !== "0";
}

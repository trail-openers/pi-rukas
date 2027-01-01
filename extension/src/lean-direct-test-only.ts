/**
 * lean-direct-test-only — recognize a tree whose changes are all tests and fold it immediately.
 *
 * The direct step uses this before buying a finisher: there is no source change to finish, and the
 * fold's own report supplies the handback's reverted paths. Keeping the git classification here
 * also leaves the step's dispatch and recovery flow unchanged.
 */
import type { DirectFoldOutcome } from "./lean-direct-fell-fold.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { changedSet } from "./lean/build-git.ts";
import type { BuildExec } from "./lean/build-types.ts";

/** A fold error after test-only detection, kept distinct from a failed change-set read. */
export class DirectTestOnlyFoldError extends Error {
  constructor(readonly original: unknown) {
    super("the test-only fold failed");
  }
}

/** Fold `opts.fold` only when every changed path is test-side; otherwise return `undefined`. */
export async function directTestOnlyFold(opts: {
  exec: BuildExec;
  wt: string;
  headBefore: string;
  verify: Parameters<typeof directTestFileProblem>[1];
  fold: () => Promise<DirectFoldOutcome>;
}): Promise<DirectFoldOutcome | undefined> {
  const roots = await directSourceRoots(opts.exec, opts.wt, opts.headBefore, opts.verify);
  const changed = await changedSet(opts.exec, opts.wt, opts.headBefore);
  if (
    changed.length === 0 ||
    !changed.every((rel) => directTestFileProblem(rel, opts.verify, roots) !== undefined)
  )
    return undefined;
  try {
    return await opts.fold();
  } catch (err) {
    throw new DirectTestOnlyFoldError(err);
  }
}

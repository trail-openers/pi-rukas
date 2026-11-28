/**
 * lean-direct-fold — the build fold for the DIRECT attempt: same primitive, no frozen contract,
 * and no test file kept.
 *
 * `normaliseBuild` (`lean/build-normalise.ts`) is the run's one design for "the tree is not
 * trustworthy": capture the bytes worth keeping, reset to a known commit, rewrite them, prove the
 * commit. The direct attempt has no frozen map — none exists before `specify` — so the two checks
 * that guard frozen bytes are vacuous (an empty map matches vacuously), and the fold is given an
 * empty map rather than a second fold.
 *
 * What this module adds is the one rule the direct seat's prompt states: a test file is not kept.
 * `specify` freezes the acceptance tests at the run's BASE commit, so a direct attempt that left a
 * test file on the branch would move `specify`'s base and the run would freeze tests its own
 * builder wrote. So every changed path the project would call a test is named to the fold's
 * protected predicate: it is REVERTED by the reset, disclosed as such, and never captured.
 *
 * Lives outside `src/lean/` with the mode's other modules: the primitive stays engine code, the
 * policy of what a direct attempt may keep is the mode's.
 */
import { changedSet } from "./lean/build-git.ts";
import { normaliseBuild } from "./lean/build-normalise.ts";
import type { BuildExec, NormaliseReport } from "./lean/build-types.ts";
import { globMatches, testLocationOf } from "./lean/config-test-location.ts";

/** A file whose own name reads as a test, whatever the project configured. */
const TEST_BASENAME = /(^|[._-])(test|tests|spec|specs)([._-]|$)|\.(test|spec)\.[^/]+$/i;

/** The fold report plus the direct rule's own reverted list: paths the reset put back because
 *  this attempt ships source only (`lean-direct-fold.ts`). */
export interface DirectFoldReport extends NormaliseReport {
  revertedTest?: string[];
}

/** Why `rel` is a test file this attempt may not keep, or `undefined` when it is source. */
export function directTestFileProblem(
  rel: string,
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string },
): string | undefined {
  const base = rel.split("/").pop() ?? "";
  const loc = testLocationOf(verify);
  if (loc !== undefined) {
    if (loc.testDirs.some((d) => rel.startsWith(`${d}/`)))
      return "inside the project's test directory";
    if (loc.testGlob !== undefined && globMatches(loc.testGlob, base))
      return "matches the project's test name pattern";
  }
  return TEST_BASENAME.test(base) ? "its name reads as a test file" : undefined;
}

/**
 * Fold the direct child's work into one commit on `headBefore`, keeping source only.
 *
 * Returns the fold's report; `files: []` means the attempt produced nothing, which is the
 * fall-through answer rather than a fault. A changed path {@link directTestFileProblem} calls a
 * test is reverted by the fold's reset and lands in `reverted` with {@link
 * DIRECT_TEST_REVERT_WHY}-style wording, never in `files`.
 */
export async function normaliseDirectBuild(opts: {
  exec: BuildExec;
  wt: string;
  repoRoot: string;
  branch: string;
  headBefore: string;
  attempt: number;
  issue: number;
  /** The run's config verify block, for the project's own test location. */
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string };
  /** The project's configured protected globs, from the run's base-commit config. */
  protected?: readonly string[];
  /** The aggregate capture ceiling in bytes; absent, the production ceiling applies. */
  captureCeiling?: number;
}): Promise<DirectFoldReport> {
  const { exec, wt } = opts;
  // `normaliseBuild`'s protected predicate takes GLOBS matched verbatim, so the direct rule is
  // stated as the exact paths the child wrote: the changed set is read once, before any write, so
  // the fold's list and this list cannot disagree about what the child touched. A path the child
  // never wrote costs nothing.
  const tests = (await changedSet(exec, wt, opts.headBefore)).filter(
    (rel) => directTestFileProblem(rel, opts.verify) !== undefined,
  );
  const report = await normaliseBuild({
    exec,
    wt,
    repoRoot: opts.repoRoot,
    branch: opts.branch,
    headBefore: opts.headBefore,
    // The shape of this mode: nothing is frozen yet, so nothing is restored and the commit's leak
    // filter has no frozen path to name.
    frozen: {},
    attempt: opts.attempt,
    issue: opts.issue,
    ...(opts.captureCeiling === undefined ? {} : { budget: undefined }),
    protected: [...(opts.protected ?? []), ...tests],
  });
  // The fold already reported them under `reverted`; the direct list is the same paths, kept
  // apart so the step's reason can name the rule that moved them.
  return tests.length === 0 ? report : { ...report, revertedTest: [...tests] };
}

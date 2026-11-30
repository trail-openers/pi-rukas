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
import { leanDirectCompleteFixEnabled } from "./lean-direct-complete-fix-switch.ts";
import { changedSet } from "./lean/build-git.ts";
import { normaliseBuild } from "./lean/build-normalise.ts";
import type { BuildExec, NormaliseReport } from "./lean/build-types.ts";
import { globMatches, testLocationOf } from "./lean/config-test-location.ts";

/** A file whose own name reads as a test, whatever the project configured. */
const TEST_BASENAME = /(^|[._-])(test|tests|spec|specs)([._-]|$)|\.(test|spec)\.[^/]+$/i;

/** Under the complete-fix brief the seat writes tests of its own, so the source-only rule also
 *  reads a path as a test when a directory on it is a test directory, or its name is a test-only
 *  support file. Off the switch the rule is the release's, byte for byte. */
const SELF_TEST_DIR = /(^|\/)(tests?|__tests__|specs?)\//i;
const SELF_TEST_SUPPORT = /^conftest\.py$|\.snap$|\.cy\.[^/]+$/i;

/** A configured test directory that holds only tests. Under the complete-fix brief a test directory
 *  whose own name is not a test directory's (`toqito`, a package root with its tests beside the
 *  source) does NOT make every file under it a test: the name rules below still revert the tests
 *  in it. pi-ab-bench c39 (toqito, `verify.testDir` = the package root): this rule reverted 445
 *  lines of source and the attempt fell through. Off the switch, every configured directory. */
const TEST_ONLY_DIR = /(^|\/)(tests?|__tests__|specs?|testing)$/i;
function testOnlyDir(dir: string): boolean {
  return !leanDirectCompleteFixEnabled() || TEST_ONLY_DIR.test(dir.replace(/\/+$/, ""));
}

/** Why `rel` is a test file this attempt may not keep, or `undefined` when it is source. */
export function directTestFileProblem(
  rel: string,
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string },
): string | undefined {
  const base = rel.split("/").pop() ?? "";
  const loc = testLocationOf(verify);
  if (loc !== undefined) {
    if (loc.testDirs.some((d) => rel.startsWith(`${d}/`) && testOnlyDir(d)))
      return "inside the project's test directory";
    if (loc.testGlob !== undefined && globMatches(loc.testGlob, base))
      return "matches the project's test name pattern";
  }
  if (TEST_BASENAME.test(base)) return "its name reads as a test file";
  if (leanDirectCompleteFixEnabled()) {
    if (SELF_TEST_DIR.test(rel)) return "a directory on its path is a test directory";
    if (SELF_TEST_SUPPORT.test(base)) return "its name is a test-support file";
  }
  return undefined;
}

/**
 * Fold the direct child's work into one commit on `headBefore`, keeping source only.
 *
 * Returns the fold's report; `files: []` means the attempt produced nothing, which is the
 * fall-through answer rather than a fault. A changed path {@link directTestFileProblem} calls a
 * test is given to the fold's protected predicate, so the reset reverts it and the fold's own
 * `reverted` list names it: a test file never reaches `files`.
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
}): Promise<NormaliseReport> {
  const { exec, wt } = opts;
  // `normaliseBuild`'s protected predicate takes GLOBS matched verbatim, so the direct rule is
  // stated as the exact paths the child wrote: the changed set is read once, before any write, so
  // the fold's list and this list cannot disagree about what the child touched. A path the child
  // never wrote costs nothing.
  const tests = (await changedSet(exec, wt, opts.headBefore)).filter(
    (rel) => directTestFileProblem(rel, opts.verify) !== undefined,
  );
  return await normaliseBuild({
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
    protected: [...(opts.protected ?? []), ...tests],
  });
}

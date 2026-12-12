/**
 * lean-direct-fold — the build fold for the DIRECT attempt: same primitive, no frozen contract,
 * and no test file kept.
 *
 * `normaliseBuild` (`lean/build-normalise.ts`) is the run's one design for "the tree is not
 * trustworthy": capture the bytes worth keeping, reset to a known commit, rewrite them, prove the
 * commit. The direct attempt has no frozen map — none exists — so the two checks
 * that guard frozen bytes are vacuous (an empty map matches vacuously), and the fold is given an
 * empty map rather than a second fold.
 *
 * What this module adds is the one rule the direct seat's prompt states: a test file is not kept.
 * A direct attempt that left a test file on the branch would move the run's base and let the run
 * judge tests its own builder wrote. So every changed path the project would call a test is named to the fold's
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

/** Prose. `.txt` is absent: it is as often test data as a document. */
const PROSE = /\.(mdx?|markdown|rst|adoc|asciidoc|org)$/i;
/** Where a document lives: the repository root, or under a documentation directory at any depth that
 *  no `spec(s)/` directory holds. `.github/` is absent: the fold's protected paths revert it. */
const DOC_PLACE =
  /^([^/]+|((?!specs?\/)[^/]+\/)*(docs?|documentation|adrs?|rfcs?|architecture\/decisions)\/.+)$/i;
/** A directory of tests, or of the data tests read. */
const TEST_DATA_DIR =
  /(^|[/._-])(tests?|doctests?|testdata|testcases?|e2e|fixtures?|snapshots?|goldens?|cassettes?)([._-][^/]*)?\//i;

/**
 * Is `rel` a document the name and directory rules must not revert (#2676)? By PLACE, because a name
 * cannot tell one from test data (`specs/login.md` is a Gauge test).
 */
function isDocument(rel: string): boolean {
  return PROSE.test(rel) && DOC_PLACE.test(rel) && !TEST_DATA_DIR.test(rel);
}

/** A package marker at a directory's root: the directory is an importable source package. */
const PACKAGE_MARKERS = ["__init__.py", "index.ts", "index.js", "index.mjs", "index.tsx"];

/**
 * The configured test directories that are SOURCE PACKAGE roots at `base`: a marker file
 * ({@link PACKAGE_MARKERS}) sits directly in them. Under the complete-fix brief, such a directory
 * does not make every file under it a test, because its tests sit beside the source (pi-ab-bench
 * c39, toqito: `verify.testDir` was the package root and the rule reverted 445 lines of source).
 * The name rules still revert the tests in it. Any other test directory, whatever its name
 * (`e2e`, `integration`, `t`), keeps the strict rule. Off the switch, none.
 */
export async function directSourceRoots(
  exec: BuildExec,
  wt: string,
  base: string,
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string },
): Promise<string[]> {
  const loc = testLocationOf(verify);
  if (!leanDirectCompleteFixEnabled() || loc === undefined) return [];
  const roots: string[] = [];
  for (const d of loc.testDirs)
    for (const marker of PACKAGE_MARKERS) {
      const ok = await exec("git", {
        argv: ["cat-file", "-e", `${base}:${d}/${marker}`],
        cwd: wt,
        timeout: 60_000,
      })
        .then(() => true)
        .catch(() => false);
      if (ok) {
        roots.push(d);
        break;
      }
    }
  return roots;
}

/** Why `rel` is a test file this attempt may not keep, or `undefined` when it is source. */
export function directTestFileProblem(
  rel: string,
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string },
  /** Test directories that are source package roots ({@link directSourceRoots}); none by default. */
  sourceRoots: readonly string[] = [],
): string | undefined {
  const base = rel.split("/").pop() ?? "";
  const loc = testLocationOf(verify);
  if (loc !== undefined) {
    if (loc.testDirs.some((d) => rel.startsWith(`${d}/`) && !sourceRoots.includes(d)))
      return "inside the project's test directory";
    // The pattern NAMES the test files inside the configured directories — the reading specify's
    // submit check gives it — and condemns nothing outside them. Matched against the basename
    // wherever it sits, a pattern that names only an extension (`*.rs`) would revert every source
    // file of that language in the repository.
    if (
      loc.testGlob !== undefined &&
      loc.testDirs.some((d) => rel.startsWith(`${d}/`)) &&
      globMatches(loc.testGlob, base)
    )
      return "matches the project's test name pattern";
  }
  const completeFix = leanDirectCompleteFixEnabled();
  // Precedence: configured testDir/testGlob, then test-data directory, then document, then the rest.
  const document =
    completeFix && !loc?.testDirs.some((d) => rel.startsWith(`${d}/`)) && isDocument(rel);
  if (!document && TEST_BASENAME.test(base)) return "its name reads as a test file";
  if (completeFix) {
    if (!document && SELF_TEST_DIR.test(rel)) return "a directory on its path is a test directory";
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
  const roots = await directSourceRoots(exec, wt, opts.headBefore, opts.verify);
  const tests = (await changedSet(exec, wt, opts.headBefore)).filter(
    (rel) => directTestFileProblem(rel, opts.verify, roots) !== undefined,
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

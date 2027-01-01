/**
 * lean-direct-fold — the build fold for the DIRECT attempt: same primitive, no frozen contract.
 *
 * `normaliseBuild` (`lean/build-normalise.ts`) is the run's one design for "the tree is not
 * trustworthy": capture the bytes worth keeping, reset to a known commit, rewrite them, prove the
 * commit. The direct attempt has no frozen map — none exists — so the two checks
 * that guard frozen bytes are vacuous (an empty map matches vacuously), and the fold is given an
 * empty map rather than a second fold.
 *
 * What this module adds is the one rule the direct seat's prompt states: a test file is not kept.
 * A direct attempt that left a test file on the branch would move the run's base and let the run
 * judge tests its own builder wrote. So every changed path the project would call a test is named
 * to the fold's protected predicate: it is REVERTED by the reset and never captured.
 *
 * The fold also refuses a remainder whose kept files reference paths it reverted (#2987): a head
 * whose script calls a source the reset deleted is not a draft, it is a broken tree with a commit
 * on it. The scan and its gates live in {@link directRevertedReferenceHits} below.
 *
 * Lives outside `src/lean/` with the mode's other modules: the primitive stays engine code, the
 * policy of what a direct attempt may keep is the mode's.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { execWithSignal } from "./exec-cancel.ts";
import { leanDirectFoldDepGuardEnabled } from "./lean-direct-fold-dep-guard-switch.ts";
import { BuildInfraError } from "./lean/build-errors.ts";
import { changedSet, must } from "./lean/build-git.ts";
import { normaliseBuild } from "./lean/build-normalise.ts";
import type { BuildExec, NormaliseReport } from "./lean/build-types.ts";
import { globMatches, testLocationOf } from "./lean/config-test-location.ts";
import { foldProtectedPredicate } from "./lean/protected-globs.ts";

/** A file whose own name reads as a test, whatever the project configured. */
const TEST_BASENAME = /(^|[._-])(test|tests|spec|specs)([._-]|$)|\.(test|spec)\.[^/]+$/i;

/** The child may write tests of its own, so the source-only rule also reads a path as a test when
 *  a directory on it is a test directory, or its name is a test-only support file. */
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
 * Is `rel` a document that the name and directory rules do not classify as test-side (#2676)? By
 * PLACE, because a name cannot tell one from test data (`specs/login.md` is a Gauge test).
 */
function isDocument(rel: string): boolean {
  return PROSE.test(rel) && DOC_PLACE.test(rel) && !TEST_DATA_DIR.test(rel);
}

/** A package marker at a directory's root: the directory is an importable source package. */
const PACKAGE_MARKERS = ["__init__.py", "index.ts", "index.js", "index.mjs", "index.tsx"];

/**
 * The configured test directories that are SOURCE PACKAGE roots at `base`, for test-side
 * classification: a marker file
 * ({@link PACKAGE_MARKERS}) sits directly in them. Such a directory does not make every file under it
 * a test, because its tests sit beside the source (pi-ab-bench c39, toqito: `verify.testDir` was the
 * package root and the attempts rule misclassified 445 lines of source). Basename and test-support
 * rules still classify tests in it; the source root's own directory name does not. Any other test
 * directory, whatever its name (`e2e`, `integration`, `t`), keeps the strict rule.
 */
export async function directSourceRoots(
  exec: BuildExec,
  wt: string,
  base: string,
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string },
): Promise<string[]> {
  const loc = testLocationOf(verify);
  if (loc === undefined) return [];
  const roots: string[] = [];
  for (const d of loc.testDirs)
    for (const marker of PACKAGE_MARKERS) {
      const found = await must(
        exec,
        wt,
        ["ls-tree", "-z", base, "--", `${d}/${marker}`],
        `probe ${d}/${marker} at ${base}`,
      );
      if (found !== "") {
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
  const sourceRoot = sourceRoots.find((d) => rel.startsWith(`${d}/`));
  const selfTestPath = sourceRoot === undefined ? rel : rel.slice(sourceRoot.length + 1);
  if (loc !== undefined) {
    if (loc.testDirs.some((d) => rel.startsWith(`${d}/`) && !sourceRoots.includes(d)))
      return "inside the project's test directory";
    // The pattern NAMES the test files inside the configured directories — the reading specify's
    // submit check gives it — and classifies nothing outside them. Matched against the basename
    // wherever it sits, a pattern that names only an extension (`*.rs`) would classify every source
    // file of that language in the repository as test-side.
    if (
      loc.testGlob !== undefined &&
      loc.testDirs.some((d) => rel.startsWith(`${d}/`)) &&
      globMatches(loc.testGlob, base)
    )
      return "matches the project's test name pattern";
  }
  // Precedence: configured testDir/testGlob, then test-data directory, then document, then the rest.
  const document = !loc?.testDirs.some((d) => rel.startsWith(`${d}/`)) && isDocument(rel);
  if (!document && TEST_BASENAME.test(base)) return "its name reads as a test file";
  // A source package root may itself be named `tests`; its own directory name does not make its
  // source files tests. Nested test directories still do, and basename/test-support rules apply
  // inside the root.
  if (!document && SELF_TEST_DIR.test(selfTestPath))
    return "a directory on its path is a test directory";
  if (SELF_TEST_SUPPORT.test(base)) return "its name is a test-support file";
  return undefined;
}

/** Module words too generic to identify a reference: a bare-name match on these fires on nearly
 *  every project and says nothing. The full-path and basename forms still judge such files. */
const GENERIC_STEMS = new Set(["mod", "index", "init", "__init__", "main", "lib"]);

/** The module-name stem: the basename up to the first dot — `retry.test.sh` and `retry.ts` both
 *  read as `retry`. Tests are conventionally NAMED for the module they test, which is why the
 *  companion rule in {@link directRevertedReferenceHits} exists. */
function stemOf(rel: string): string {
  return (rel.split("/").pop() ?? "").split(".")[0] ?? "";
}

/** Is a directory component of `rel` a test place — configured, or test-/fixture-named by the
 *  rules above? A file sitting there is named for its SUBJECT, so a kept file's bare mention of
 *  that name reads as the subject, not as a reference to the file. */
function sitsInTestPlace(
  rel: string,
  verify: Parameters<typeof directTestFileProblem>[1],
): boolean {
  const dir = rel.slice(0, rel.lastIndexOf("/") + 1);
  const loc = testLocationOf(verify);
  return (
    loc?.testDirs.some((d) => rel.startsWith(`${d}/`)) ||
    SELF_TEST_DIR.test(rel) ||
    TEST_DATA_DIR.test(dir)
  );
}

/**
 * The #2987 reference scan: which kept files name a reverted path.
 *
 * The forms, cheapest first:
 *  - the full relative path or the basename with extension, anywhere in the file: a script
 *    invoking a file the reset deleted. Judged on every reverted path — these spellings are
 *    specific enough not to read as prose.
 *  - the module-name stem in a position an import takes: a path segment (`/stem`, `.stem`,
 *    `::stem`), or directly after an import verb (`mod export;`, `use deep::helper()`).
 *  - the stem as a bare word — only where a bare name is how a file gets referenced at all: a
 *    path sitting OUTSIDE every test place. Inside one, the name is the file's subject.
 *
 * All stem forms are skipped when the stem is a generic module word, or when a KEPT file shares
 * it: the project's own `src/retry.ts` is kept exactly because `tests/retry.test.ts` is what the
 * child wrote against it, and the kept sibling owns the word — the #2986 rehearsal's false
 * positive. `read` answers the kept file's text, or `undefined` for one that cannot be read.
 */
export function directRevertedReferenceHits(
  kept: readonly string[],
  reverted: readonly string[],
  read: (rel: string) => string | undefined,
  verify: Parameters<typeof directTestFileProblem>[1],
): Array<{ kept: string; reverted: string }> {
  if (kept.length === 0 || reverted.length === 0) return [];
  // A kept deletion owns no name: its file is gone.
  const keptStems = new Set(
    kept.filter((rel) => read(rel) !== undefined).map((rel) => stemOf(rel).toLowerCase()),
  );
  const texts = new Map<string, string>();
  for (const rel of kept) {
    if (PROSE.test(rel.split("/").pop() ?? "")) continue; // a document may name anything
    const text = read(rel);
    if (text !== undefined && !text.includes("\0")) texts.set(rel, text);
  }
  const hits: Array<{ kept: string; reverted: string }> = [];
  for (const rev of reverted) {
    const stem = stemOf(rev);
    const names = [rev, rev.split("/").pop() ?? ""].filter((n) => n !== "");
    const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const usable =
      stem.length >= 2 &&
      !GENERIC_STEMS.has(stem.toLowerCase()) &&
      !keptStems.has(stem.toLowerCase());
    const forms: RegExp[] = [];
    if (usable) {
      forms.push(new RegExp(`(?:^|[/.:])${esc}(?![\\w])`, "m"));
      forms.push(
        new RegExp(
          `(?:^|[^\\w])(?:import|from|use|require|require_relative|include|mod|load|source|exec)["' ]*[\\w@./$:\\-]*${esc}(?![\\w])`,
          "m",
        ),
      );
      if (!sitsInTestPlace(rev, verify)) forms.push(new RegExp(`(?<![\\w$.])${esc}(?![\\w$])`));
    }
    for (const [keptRel, text] of texts) {
      if (names.some((n) => text.includes(n)) || forms.some((re) => re.test(text)))
        hits.push({ kept: keptRel, reverted: rev });
    }
  }
  return hits;
}

export interface DirectChangedSet {
  changed: string[];
  tests: string[];
}

/** Read the changed set and the exact test paths, keeping rename endpoints together. */
export async function directChangedPaths(
  exec: BuildExec,
  wt: string,
  headBefore: string,
  verify: Parameters<typeof directTestFileProblem>[1],
): Promise<DirectChangedSet> {
  const roots = await directSourceRoots(exec, wt, headBefore, verify);
  const changed = await changedSet(exec, wt, headBefore);
  const tests = new Set(
    changed.filter((rel) => directTestFileProblem(rel, verify, roots) !== undefined),
  );
  // A rename is one change, not two independent classifications. Git's --no-renames changed set
  // contains both endpoints; ask for the pairs separately and protect both when either is test-side.
  const renameCommands: string[][] = [
    ["diff", "--find-renames", "--diff-filter=R", "--name-status", "-z", headBefore],
    ["diff", "--cached", "--find-renames", "--diff-filter=R", "--name-status", "-z", headBefore],
    ["diff", "--find-renames", "--diff-filter=R", "--name-status", "-z"],
  ];
  const renameOutputs: string[] = [];
  for (const argv of renameCommands)
    renameOutputs.push(await must(exec, wt, argv, "read rename pairs against the head"));
  for (const renameOutput of renameOutputs) {
    const renameFields = renameOutput.split("\0").filter((field) => field !== "");
    if (renameFields.length % 3 !== 0)
      throw new BuildInfraError("could not parse the rename pairs against the head");
    for (let i = 0; i < renameFields.length; i += 3) {
      const kind = renameFields[i];
      const oldPath = renameFields[i + 1];
      const newPath = renameFields[i + 2];
      if (
        kind === undefined ||
        !kind.startsWith("R") ||
        oldPath === undefined ||
        newPath === undefined
      )
        throw new BuildInfraError("could not parse the rename pairs against the head");
      if (
        directTestFileProblem(oldPath, verify, roots) !== undefined ||
        directTestFileProblem(newPath, verify, roots) !== undefined
      ) {
        tests.add(oldPath);
        tests.add(newPath);
      }
    }
  }
  return { changed, tests: [...tests] };
}

/**
 * Fold the direct child's work into one commit on `headBefore`, keeping source only.
 *
 * Returns the fold's report; `files: []` means the attempt produced nothing, which is the
 * fall-through answer rather than a fault. A changed path {@link directTestFileProblem} calls a
 * test is given to the fold's protected predicate, so the reset reverts it and the fold's own
 * `reverted` list names it: a test file never reaches `files`.
 *
 * After the commit, {@link directRevertedReferenceHits} asks whether the kept bytes name a reverted
 * path the reset DELETED (one the child created — a reverted path that existed at `headBefore`
 * still exists at head, and a reference to it is not a broken remainder). A hit throws: the fold
 * fails the way any other fold failure does — the caller resets the tree and the run falls
 * through — rather than delivering a head that cannot work (#2987).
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
  /** The run's kill signal, applied to every git call in the fold. */
  signal?: AbortSignal;
}): Promise<NormaliseReport> {
  const { wt } = opts;
  const exec = execWithSignal(opts.exec, opts.signal);
  // Read the changed set before the reset: the exact test paths are the direct rule's protected
  // entries, while the project's own protected globs remain separate for the taken-back record.
  const { tests } = await directChangedPaths(exec, wt, opts.headBefore, opts.verify);
  const report = await normaliseBuild({
    exec: opts.exec,
    wt,
    repoRoot: opts.repoRoot,
    branch: opts.branch,
    headBefore: opts.headBefore,
    // The shape of this mode: nothing is frozen yet, so nothing is restored and the commit's leak
    // filter has no frozen path to name.
    frozen: {},
    attempt: opts.attempt,
    issue: opts.issue,
    protected: opts.protected,
    protectedExact: tests,
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  });
  // What the fold took back that the PROJECT protects (#3269): the built-in list and the
  // configured globs, asked through the fold's own predicate.
  const isProtected = foldProtectedPredicate(opts.protected);
  const protectedReverted = report.reverted.filter(isProtected);
  if (protectedReverted.length > 0) report.protectedReverted = protectedReverted;
  if (report.files.length === 0 || report.reverted.length === 0 || !leanDirectFoldDepGuardEnabled())
    return report;
  // The reset only DELETES a reverted path the child created; one that existed at `headBefore`
  // came back with its base bytes, so a reference to it still lands on a real file. The guard
  // reads the fold it just made, which is where the kept/reverted split is knowable at all.
  const gone: string[] = [];
  for (const rel of report.reverted) {
    const atBase = await exec("git", {
      argv: ["cat-file", "-e", `${opts.headBefore}:${rel}`],
      cwd: wt,
      timeout: 60_000,
    })
      .then(() => true)
      .catch(() => false);
    if (!atBase) gone.push(rel);
  }
  const hits = directRevertedReferenceHits(
    report.files,
    gone,
    (rel) => {
      try {
        return readFileSync(path.join(wt, rel), "utf8");
      } catch {
        return undefined;
      }
    },
    opts.verify,
  );
  if (hits.length > 0) {
    const named = hits.slice(0, 8).map((h) => `${h.kept} -> ${h.reverted}`);
    // The reset already took the protected paths back: the refusal carries them, so the step can
    // still say so (#3269) though no report comes back.
    throw Object.assign(
      new BuildInfraError(
        `the fold kept files that reference reverted deleted path(s): ${named.join(", ")}${hits.length > 8 ? ` (+${String(hits.length - 8)} more)` : ""}`,
      ),
      protectedReverted.length === 0 ? {} : { protectedReverted },
    );
  }
  return report;
}

/** How many changed paths since `headBefore` are neither test-side nor protected; -1 unreadable. */
export async function changedSourceCount(
  exec: BuildExec,
  wt: string,
  headBefore: string,
  verify: Parameters<typeof directTestFileProblem>[1],
  protectedPaths?: readonly string[],
): Promise<number> {
  try {
    const { changed, tests } = await directChangedPaths(exec, wt, headBefore, verify);
    const isProtected = foldProtectedPredicate(protectedPaths);
    const testPaths = new Set(tests);
    return changed.filter((rel) => !isProtected(rel) && !testPaths.has(rel)).length;
  } catch {
    return -1;
  }
}

/**
 * lib/lean-direct-rows — the small facts the #2676 rows share, kept out of the test files so the two
 * on-arm files can stay under the repository's 500-line cap without each re-declaring them.
 *
 * These are the answers a row states rather than the verdict it expects: what a child's "I built the
 * thing" looks like on the tree, the project's own suite command as its `.pi/work.json` describes it,
 * and the switch that turns the mode on.
 */

/** A child's answer that means "I built the thing": one new source file, one edited. */
export const SOURCE_WRITE = {
  "src/retry.ts": "export const retry = () => 2;\n",
  "src/backoff.ts": "export const backoff = (n: number) => n * 2;\n",
};

/** The project's suite, as its own `.pi/work.json` describes it: a tier that runs the tree's runner,
 *  and the per-test report command the roster reads. The scripts themselves are seeded by the
 *  harness and left PASSING — nothing here scripts a verdict. */
export const PROJECT_SUITE = {
  fast: "./run-all.sh",
  testDir: "tests",
  testGlob: "*_test.ts",
  roster: "bash ./run-all.sh {dir} {report}",
};

/** The files a case asks the harness to put on the base commit so the project HAS a suite: the named
 *  test plus the runner both legs call. */
export function suiteFilesOf(test: string): string[] {
  return [test, "run-all.sh"];
}

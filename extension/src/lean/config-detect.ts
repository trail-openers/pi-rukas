/**
 * lean/config-detect — the project test command an unprepared run (`lean-unprepared.ts`) compares its
 * base and its head with, read off the manifests at the run's base commit.
 *
 * Only pytest is detected: it is the one runner the roster can ask for per-test names by itself
 * (`rosterStartProblem`). Anything else is a reason, which the gate records. Nobody confirmed the
 * command, so it answers the comparison alone: it is never a tier, and it admits no run at `ready`.
 */
import { type ConfigExec, type WorkConfig, gitShow } from "./config.ts";
import type { VerifyExec } from "./verify-types.ts";

/** The command and the manifest that names it, or why there is none. */
export type DetectedSuite =
  | { verify: WorkConfig["verify"]; from: string }
  | { verify?: undefined; reason: string };

/**
 * pytest's default `python_files`, as one value: `|` separates the alternatives. A user's `verify.testGlob`
 * cannot hold `|` (`validateTestGlob` refuses shell metacharacters), so no configured pattern is read as two.
 */
export const PYTEST_DEFAULT_GLOB = "test_*.py|*_test.py";

export async function detectSuite(
  exec: VerifyExec,
  repoRoot: string,
  baseSha: string,
): Promise<DetectedSuite> {
  const [pyproject, ini, conftest, pkg] = await Promise.all(
    ["pyproject.toml", "pytest.ini", "conftest.py", "package.json"].map((file) =>
      // The gate's executor may omit stderr, which `gitShow` reads off errors only.
      gitShow(exec as ConfigExec, repoRoot, `${baseSha}:${file}`),
    ),
  );
  const from =
    ini !== undefined
      ? "pytest.ini"
      : conftest !== undefined
        ? "conftest.py"
        : pyproject?.includes("pytest")
          ? "pyproject.toml"
          : undefined;
  // Beside a pytest signal a package.json says nothing: Python projects keep one for assets and tools.
  if (from === undefined)
    return {
      reason:
        pyproject !== undefined
          ? "pyproject.toml names no pytest"
          : pkg !== undefined
            ? "the test script of package.json gives no per-test names to compare"
            : "no pytest signal and no package.json at the base",
    };
  // It goes on past a module it cannot collect. The empty directory is the whole tree, as it runs. Both of
  // pytest's default `python_files` patterns: the setting is not read, so a project that overrides it is
  // compared by these two names only.
  const test = "pytest -q --continue-on-collection-errors {file}";
  return { verify: { test, testDir: "", testGlob: PYTEST_DEFAULT_GLOB }, from };
}

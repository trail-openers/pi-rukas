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
  if (pkg !== undefined)
    return {
      reason:
        from === undefined && pyproject === undefined
          ? "the test script of package.json gives no per-test names to compare"
          : "both a Python and a Node manifest",
    };
  if (from === undefined)
    return {
      reason:
        pyproject === undefined
          ? "no pytest signal and no package.json at the base"
          : "pyproject.toml names no pytest",
    };
  // It goes on past a module it cannot collect. The empty directory is the whole tree, as it runs.
  const test = "pytest -q --continue-on-collection-errors {file}";
  return { verify: { test, testDir: "", testGlob: "test_*.py" }, from };
}

#!/usr/bin/env bun
/** A green base probe must not spend the direct step's finisher reserve. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { execp } from "../src/exec.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { verifyCmdAtHead } from "../src/lean/verify-cmd.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { ON_SPEC_BODY, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { FULL } from "./lib/lean-direct-gate-harness.ts";
import { SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";

const start = 1_700_000_000_000;
let clock = start;
const report = (argv: readonly string[] | undefined): string | undefined =>
  argv?.find((word) => word.startsWith("--junitxml="))?.slice("--junitxml=".length);
const xml =
  '<testsuite><testcase classname="tests.t" name="a"></testcase><testcase classname="tests.t" name="b"></testcase></testsuite>';
const exec = async (cmd: string, opts: Record<string, unknown> = {}) => {
  if (cmd === "lint" && String(opts.cwd ?? "").endsWith("-base")) {
    clock += 600_000;
    return { stdout: "", stderr: "" };
  }
  if (cmd === "git") return await gitExec(cmd, opts as never);
  if (cmd === "node") {
    throw Object.assign(new Error("canary"), { code: 1, stdout: "", stderr: "TS2322" });
  }
  if (cmd === "pytest" || cmd.startsWith("pytest ")) {
    const at = report(opts.argv as readonly string[] | undefined);
    if (at !== undefined) writeFileSync(at, xml);
    return { stdout: "", stderr: "" };
  }
  return { stdout: "", stderr: "" };
};

try {
  const ran = await withEnv(
    {
      PI_ENSEMBLE_CYCLE_DEADLINE: String(start + 20 * 60_000),
      PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "1000",
      PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS: "600000",
      PI_ENSEMBLE_DEVELOP_BASELINE_PROBE: "1",
      PI_ENSEMBLE_VERIFY: "1",
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1",
    },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }, {}],
        directFirst: true,
        now: () => clock,
        baseFiles: { "tests/t.py": "\n", "t.py": "\n" },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        telemetryGate: {
          verify: {
            fast: "lint",
            full: FULL,
            test: "pytest -q {file}",
            testGlob: "*_test.ts",
          },
          testDir: "tests",
        },
        telemetry: {
          exec: exec as never,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base, false),
          readVerifyCmd: (wt: string, head: string) => verifyCmdAtHead(execp, wt, head),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
      }),
  );
  assert.equal(
    ran.result.run.steps.find((step) => step.state === "direct")?.outcome?.kind,
    "delivered",
  );
  assert.equal(
    ran.prompts.length,
    2,
    `a green base pre-check must leave the finisher room just as it had before the check (${ran.prompts.length} prompts)`,
  );
} finally {
  clock = start;
}

console.log("✓ test-lean-direct-base-verify-deadline");

#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExecOpts } from "../src/exec.ts";
import { buildProjectRoster } from "../src/lean/verify-roster.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";

const sandbox = mkdtempSync(path.join(tmpdir(), "review-3149-narrowed-base-"));
const repo = path.join(sandbox, "repo");
try {
  mkdirSync(path.join(repo, "tests"), { recursive: true });
  spawnGit(repo, "init", "-q");
  writeFileSync(path.join(repo, "tests", "a.py"), "def test_x():\n    pass\n");
  spawnGit(repo, "add", ".");
  spawnGit(repo, "commit", "-qm", "base");
  const base = spawnGit(repo, "rev-parse", "HEAD");

  const exec = (async (cmd: string, opts: ExecOpts = {}) => {
    if (cmd === "git") return await gitExec(cmd, opts);
    assert.equal(cmd, "pytest");
    const reportArg = opts.argv?.find((word) => word.includes(".lean-roster-report.xml"));
    const report = reportArg?.slice(reportArg.indexOf("=") + 1);
    assert.notEqual(report, undefined);
    const atBase = String(opts.cwd).endsWith("-roster-base");
    const narrowed = opts.argv?.some((word) => word.endsWith("tests/a.py")) === true;
    if (atBase && !narrowed) {
      throw Object.assign(new Error("whole base timed out"), { killed: true });
    }
    const failure = !atBase ? "<failure>regression</failure>" : "";
    writeFileSync(
      report as string,
      `<testsuite><testcase classname="tests.a" name="test_x">${failure}</testcase></testsuite>`,
    );
    return { stdout: "", stderr: "" };
  }) as VerifyExec;

  const outcome = await buildProjectRoster({
    exec,
    repoRoot: repo,
    wt: repo,
    baseSha: base,
    issue: 1,
    timeoutMs: 5_000,
    remainingMs: () => 0,
    concurrentBaseHead: true,
    config: {
      test: "pytest -q {file}",
      testDir: "tests",
      testGlob: "*.py",
    },
  });

  assert.equal(
    outcome.status,
    "red",
    "a timed-out speculative whole base must not suppress the successful narrowed base run",
  );
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
console.log("narrowed base fallback preserved");

#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExecOpts } from "../src/exec.ts";
import { buildProjectRoster } from "../src/lean/verify-roster.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";

const sandbox = mkdtempSync(path.join(tmpdir(), "review-3149-green-base-"));
const repo = path.join(sandbox, "repo");
try {
  mkdirSync(path.join(repo, "tests"), { recursive: true });
  writeFileSync(path.join(repo, "tests/a.test.sh"), "#!/bin/sh\nexit 0\n");
  writeFileSync(path.join(repo, "roster.sh"), "#!/bin/sh\nexit 0\n");
  spawnGit(repo, "init", "-q");
  spawnGit(repo, "add", ".");
  spawnGit(repo, "commit", "-qm", "base");
  const base = spawnGit(repo, "rev-parse", "HEAD");
  let baseRuns = 0;
  const exec = (async (cmd: string, opts: ExecOpts = {}) => {
    if (cmd === "git") return await gitExec(cmd, opts);
    const report = opts.argv?.find((word) => word.endsWith(".lean-roster-report.xml"));
    if (report !== undefined)
      writeFileSync(report, '<testsuite><testcase classname="t" name="a"></testcase></testsuite>');
    if (String(opts.cwd) !== repo) baseRuns++;
    return { stdout: "", stderr: "" };
  }) as VerifyExec;
  const outcome = await buildProjectRoster({
    exec,
    repoRoot: repo,
    wt: repo,
    baseSha: base,
    issue: 1,
    timeoutMs: 5_000,
    config: {
      test: "sh {file}",
      roster: "sh roster.sh {report}",
      testDir: "tests",
      testGlob: "*.test.sh",
    },
    concurrentBaseHead: true,
  });
  assert.equal(outcome.status, "roster");
  assert.equal(baseRuns, 0, "a green head must not pay for an unnecessary base suite");
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
console.log("green head kept the base skip");

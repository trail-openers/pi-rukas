#!/usr/bin/env bun
/** The attempts roster can overlap its head and base project-suite runs. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExecOpts } from "../src/exec.ts";
import { buildProjectRoster } from "../src/lean/verify-roster.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const sandbox = mkdtempSync(path.join(tmpdir(), "lean-roster-parallel-"));
try {
  const repo = path.join(sandbox, "repo");
  mkdirSync(path.join(repo, "tests"), { recursive: true });
  spawnGit(repo, "init", "-q");
  writeFileSync(path.join(repo, "tests/a.test.sh"), "#!/bin/sh\nexit 0\n");
  writeFileSync(path.join(repo, "roster.sh"), "#!/bin/sh\nexit 0\n");
  spawnGit(repo, "add", ".");
  spawnGit(repo, "commit", "-qm", "base");
  const base = spawnGit(repo, "rev-parse", "HEAD");
  const runs: string[] = [];
  // The first pair shares a failure so the head needs the base answer; later rows are green.
  let sharedFailure = true;
  let active = 0;
  let widest = 0;
  let baseFinished = false;
  const exec = (async (cmd: string, opts: ExecOpts = {}) => {
    if (cmd === "git") return await gitExec(cmd, opts);
    const atBase = String(opts.cwd).endsWith("-base");
    runs.push(atBase ? "base" : "head");
    active++;
    widest = Math.max(widest, active);
    const report = opts.argv?.find((word) => word.endsWith(".lean-roster-report.xml"));
    if (report !== undefined) {
      const failure = sharedFailure ? "<failure>shared</failure>" : "";
      const passing = sharedFailure
        ? '<testcase classname="t" name="b"></testcase>'
        : "";
      writeFileSync(
        report,
        `<testsuite><testcase classname="t" name="a">${failure}</testcase>${passing}</testsuite>`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 75));
    active--;
    if (atBase) baseFinished = true;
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
  assert(
    widest === 2 && runs.includes("head") && runs.includes("base"),
    `head and base suite runs overlap (widest ${String(widest)}, runs ${runs.join(",")})`,
  );
  assert(
    outcome.status === "roster" &&
      outcome.record.baseSkipped !== true &&
      outcome.record.baseTotal > 0,
    `a speculative base that ran is recorded as a run, not a skip (${outcome.status})`,
  );
  sharedFailure = false;

  // A head-side failure must not return while the already-started base leg is still using its tree.
  mkdirSync(path.join(repo, ".lean-roster-report.xml"));
  baseFinished = false;
  let rejected = false;
  try {
    await buildProjectRoster({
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
  } catch {
    rejected = true;
  }
  assert(
    rejected && baseFinished,
    `a head failure waits for the concurrent base leg (rejected ${String(rejected)}, base finished ${String(baseFinished)})`,
  );
  await new Promise((resolve) => setTimeout(resolve, 100));

  // A green head must keep its base-skip decision when the speculative base rejects before checkout.
  rmSync(path.join(repo, ".lean-roster-report.xml"), { recursive: true, force: true });
  const rejectingBaseExec = ((cmd: string, opts: ExecOpts = {}) => {
    if (cmd === "git" && opts.argv?.includes("remove")) throw new Error("base rejected");
    return exec(cmd, opts);
  }) as VerifyExec;
  const green = await buildProjectRoster({
    exec: rejectingBaseExec,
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
  assert(
    green.status === "roster" &&
      green.record.baseSkipped === true &&
      green.record.baseTotal === 0,
    `a green head is not turned unknown by an unneeded base rejection (${green.status})`,
  );
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-roster parallel checks passed.");

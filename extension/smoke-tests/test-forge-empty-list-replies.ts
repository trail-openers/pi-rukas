#!/usr/bin/env bun
/**
 * Empty forge list replies are unreadable answers, not empty collections.
 * These cases drive the public adapter methods so the command, exec seam and
 * parser are tested together; `[]` remains a real empty list.
 */

import { createForge } from "../src/forge.ts";
import { GH_PR, ghDetection, glDetection, mkExec } from "./forge-fixtures.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";

async function expectFailure(fn: () => Promise<unknown>, label: string): Promise<void> {
  let error: unknown;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  assert(error instanceof Error, `${label} did not fail closed`);
}

async function readCiLog(forge: "github" | "gitlab", stdout: string): Promise<string> {
  const det = forge === "github" ? ghDetection("acme", "widget") : glDetection("acme", "widget");
  const { fn, calls } = mkExec({ "/jobs": { stdout } });
  const adapter = createForge(det, { execFn: fn });
  const log = await adapter.ciRunLog(901);
  assert(calls.length === 1, `${forge} read a log despite there being no failed job`);
  return log;
}

const pipelineSha = "a".repeat(40);
const fullJobsPage = JSON.stringify(
  Array.from({ length: 100 }, (_, i) => ({
    name: `job-${String(i)}`,
    status: "success",
    allow_failure: false,
  })),
);

async function readGitLabJobs(firstPage: string, secondPage?: string) {
  const { fn } = mkExec({
    "glab api /projects/:id/pipelines/5001 --output json": {
      stdout: JSON.stringify({ sha: pipelineSha }),
    },
    "/jobs?per_page=100&page=1": { stdout: firstPage },
    ...(secondPage === undefined ? {} : { "/jobs?per_page=100&page=2": { stdout: secondPage } }),
  });
  const adapter = createForge(glDetection("acme", "widget"), { execFn: fn });
  if (adapter.glPipelineJobs === undefined) throw new Error("GitLab jobs reader is missing");
  return adapter.glPipelineJobs(5001);
}

async function main(): Promise<void> {
  console.log("empty forge list replies:");

  await check("gh pr checks merge readiness refuses empty stdout", async () => {
    const { fn } = mkExec({
      "gh pr view 17": { stdout: JSON.stringify(GH_PR) },
      "gh pr checks 17": { stdout: "" },
    });
    const result = await createForge(ghDetection("acme", "widget"), { execFn: fn }).mergeReadiness(17);
    assert(result.ok === false, `empty checks graded ready: ${JSON.stringify(result)}`);
  });

  await check("gh pr checks merge readiness accepts [] as an empty list", async () => {
    const { fn } = mkExec({
      "gh pr view 17": { stdout: JSON.stringify(GH_PR) },
      "gh pr checks 17": { stdout: "[]" },
    });
    const result = await createForge(ghDetection("acme", "widget"), { execFn: fn }).mergeReadiness(17);
    assert(result.ok && result.readiness === "CLEAN", `unexpected result: ${JSON.stringify(result)}`);
    assert(result.checks.length === 0, `expected no checks: ${JSON.stringify(result.checks)}`);
  });

  for (const forge of ["github", "gitlab"] as const) {
    await check(`${forge} failed-job list refuses empty stdout`, async () => {
      await expectFailure(() => readCiLog(forge, ""), `${forge} failed-job list`);
    });
    await check(`${forge} failed-job list accepts [] as an empty list`, async () => {
      assert((await readCiLog(forge, "[]")) === "", `${forge} returned a log for []`);
    });
  }

  await check("GitLab jobs page refuses empty stdout", async () => {
    await expectFailure(() => readGitLabJobs(""), "GitLab first jobs page");
  });

  await check("GitLab jobs page accepts [] as an empty list", async () => {
    const read = await readGitLabJobs("[]");
    assert(read.rows.length === 0 && !read.truncated, `unexpected read: ${JSON.stringify(read)}`);
  });

  await check("GitLab second jobs page refuses empty stdout", async () => {
    await expectFailure(() => readGitLabJobs(fullJobsPage, ""), "GitLab second jobs page");
  });

  await check("GitLab second jobs page accepts [] as the end of the rows", async () => {
    const read = await readGitLabJobs(fullJobsPage, "[]");
    assert(read.rows.length === 100 && !read.truncated, `unexpected read: ${JSON.stringify(read)}`);
  });

  forgeExitCode("All forge empty-list reply tests passed.");
}

main().catch((e) => {
  console.error("unhandled:", e);
  process.exit(1);
});

#!/usr/bin/env bun
/** Harness-derived changed-file and line-count evidence. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  captureRequiredOutputBase,
  requiredOutputState,
  verifyRequiredOutputs,
} from "../src/required-output-verification.ts";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import { armRequiredOutputSpawn } from "../src/required-output-spawn.ts";
import { finalizeRequiredOutputs } from "../src/required-outputs.ts";

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

const repo = mkdtempSync(path.join(tmpdir(), "required-output-git-"));
const outside = mkdtempSync(path.join(tmpdir(), "required-output-outside-"));
const git = (args: string[]): string =>
  execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

try {
  git(["init", "-q"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "test"]);
  mkdirSync(path.join(repo, "src"));
  const tracked = "src/tracked.ts";
  const untracked = "src/new file.ts";
  writeFileSync(path.join(repo, tracked), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const declaration = [{ name: "Changed files", verify: "changed-files" as const }];
  const base = captureRequiredOutputBase({
    cwd: repo,
    requiredOutputs: declaration,
  });
  check(
    typeof base === "string" && base.length === 40,
    "the harness captures HEAD before the child",
  );
  const armed = armRequiredOutputSpawn({
    role: "developer",
    prompt: "work",
    cwd: repo,
    requiredOutputs: declaration,
  });
  check(armed.requiredOutputBase === base, "the common spawn seam captures its own pre-child base");
  let invalidBaseRefused = false;
  try {
    requiredOutputState({
      cwd: repo,
      requiredOutputs: declaration,
      requiredOutputBase: "not-a-sha",
    });
  } catch {
    invalidBaseRefused = true;
  }
  check(invalidBaseRefused, "a malformed verification base is refused before a job");
  writeFileSync(path.join(repo, tracked), "changed\n");
  writeFileSync(path.join(repo, untracked), "new\n");
  const expected = [{ ...declaration[0], expected: [tracked, untracked] }];
  const uncommitted = verifyRequiredOutputs(expected, repo, { base })[0];
  check(
    uncommitted?.status === "verified" && uncommitted.value?.includes(untracked) === true,
    "changed-file verification includes untracked files and preserves spaces",
  );
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "child work"]);
  const committed = verifyRequiredOutputs(expected, repo, { base })[0];
  check(
    committed?.status === "verified",
    "changed-file verification diffs against the pre-child base after a commit",
  );
  const mismatch = verifyRequiredOutputs(
    [{ ...declaration[0], expected: ["not-in-the-diff"] }],
    repo,
    { base },
  )[0];
  check(mismatch?.status === "failed", "a harness-derived changed-file mismatch is not accepted");
  const claimOnly = await finalizeRequiredOutputs(
    declaration,
    {
      role: "developer",
      ok: true,
      text: "Task complete\n\n## Changed files\nnot-in-the-diff",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: 0,
        turns: 1,
      },
    },
    { cwd: repo, base },
  );
  check(
    claimOnly.requiredOutputCheck?.checks?.[0]?.verification === "verified",
    "child prose is not compared with the harness-derived changed-file list",
  );

  clearJobsForTesting();
  const job = startJob(
    { sendUserMessage: () => {} } as unknown as Parameters<typeof startJob>[0],
    {
      label: "changed-files",
      role: "ops",
      cwd: repo,
      ownerKind: "driver",
      gitLineFor: () => "",
      requiredOutputs: declaration,
      work: async () => {
        writeFileSync(path.join(repo, "src/from-job.txt"), "created by the job\n");
        return {
          role: "ops",
          ok: true,
          text: "Task complete",
          toolUses: [],
          ms: 1,
          exitCode: 0,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0,
            turns: 1,
          },
        };
      },
    },
  );
  const jobResult = await job.completion;
  check(
    jobResult.requiredOutputCheck?.checks?.[0]?.verification === "verified" &&
      jobResult.requiredOutputCheck?.checks?.[0]?.value?.includes("src/from-job.txt") === true,
    "an async job captures its own pre-child base",
  );
  clearJobsForTesting();

  writeFileSync(path.join(repo, "lines.txt"), "one\ntwo\n");
  const line = verifyRequiredOutputs(
    [
      {
        name: "Line count",
        verify: "line-count",
        path: "lines.txt",
        expected: 2,
      },
    ],
    repo,
  )[0];
  check(line?.status === "verified" && line.value === 2, "the harness reads the line count itself");
  const fromSubdir = verifyRequiredOutputs(
    [{ name: "Line count", verify: "line-count", path: "lines.txt", expected: 2 }],
    path.join(repo, "src"),
  )[0];
  check(
    fromSubdir?.status === "verified" && fromSubdir.value === 2,
    "a repo-relative line-count path is read from the repository root",
  );
  const escapeFile = path.join(outside, "escape.txt");
  writeFileSync(escapeFile, "one\ntwo\n");
  symlinkSync(escapeFile, path.join(repo, "src", "escape.ts"));
  const linked = verifyRequiredOutputs(
    [
      {
        name: "Line count",
        verify: "line-count",
        path: "src/escape.ts",
        expected: 2,
      },
    ],
    repo,
  )[0];
  check(linked?.status === "failed", "a symlink cannot escape the dispatch tree");
} finally {
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}

process.exit(failures === 0 ? 0 : 1);

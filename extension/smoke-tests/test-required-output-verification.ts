#!/usr/bin/env bun
/** Harness-derived changed-file and line-count evidence. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describeOutcome } from "../src/async-jobs-report.ts";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import { armRequiredOutputSpawn } from "../src/required-output-spawn.ts";
import {
  captureRequiredOutputBase,
  captureRequiredOutputBaseline,
  requiredOutputState,
  verifyRequiredOutputs,
} from "../src/required-output-verification.ts";
import { finalizeRequiredOutputs, requiredOutputReportLine } from "../src/required-outputs.ts";
import type { DispatchResult } from "../src/types.ts";

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

const completedResult: DispatchResult = {
  role: "developer",
  ok: true,
  text: "Task complete",
  toolUses: [],
  ms: 1,
  exitCode: 0,
};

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
  const declaration = [
    {
      name: "Changed files",
      verify: "changed-files" as const,
      paths: [tracked, untracked],
    },
  ];
  const base = captureRequiredOutputBase({
    cwd: repo,
    requiredOutputs: declaration,
  });
  check(
    typeof base === "string" && base.length === 40,
    "the harness captures HEAD before the child",
  );
  const baseline = captureRequiredOutputBaseline({
    cwd: repo,
    requiredOutputs: declaration,
  });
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
  const uncommitted = verifyRequiredOutputs(expected, repo, {
    base,
    baseline,
  })[0];
  check(
    uncommitted?.status === "verified" && uncommitted.value?.includes(untracked) === true,
    "changed-file verification includes untracked files and preserves spaces",
  );
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "child work"]);
  const committed = verifyRequiredOutputs(expected, repo, {
    base,
    baseline,
  })[0];
  check(
    committed?.status === "verified",
    "changed-file verification diffs against the pre-child base after a commit",
  );
  if (base === null || base === undefined) throw new Error("missing test base");
  git(["read-tree", base]);
  git(["checkout", base, "--", tracked]);
  rmSync(path.join(repo, untracked));
  const restored = verifyRequiredOutputs(expected, repo, { base, baseline })[0];
  check(
    restored?.status === "verified" &&
      restored.value?.includes(tracked) === true &&
      restored.value?.includes(untracked) === true,
    "committed paths remain visible when the worktree is restored to base bytes",
  );
  const mismatch = verifyRequiredOutputs(
    [{ ...declaration[0], expected: ["not-in-the-diff"] }],
    repo,
    { base, baseline },
  )[0];
  check(mismatch?.status === "failed", "a harness-derived changed-file mismatch is not accepted");
  const withoutBaseline = verifyRequiredOutputs(expected, repo, { base })[0];
  check(
    withoutBaseline?.status === "failed",
    "changed-file evidence fails closed without a baseline",
  );
  git(["update-index", "--skip-worktree", tracked]);
  const masked = verifyRequiredOutputs(expected, repo, { base, baseline })[0];
  check(
    masked?.status === "verified" && masked.value?.includes(tracked) === true,
    "skip-worktree cannot hide a child edit from the harness-owned index",
  );
  git(["update-index", "--no-skip-worktree", tracked]);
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
    { cwd: repo, base, baseline },
  );
  check(
    claimOnly.requiredOutputCheck?.checks?.[0]?.verification === "verified",
    "child prose is not compared with the harness-derived changed-file list",
  );

  clearJobsForTesting();
  const jobDeclaration = [
    {
      name: "Changed files",
      verify: "changed-files" as const,
      paths: ["src/from-job.txt"],
    },
  ];
  const job = startJob({ sendUserMessage: () => {} } as unknown as Parameters<typeof startJob>[0], {
    label: "changed-files",
    role: "ops",
    cwd: repo,
    ownerKind: "driver",
    gitLineFor: () => "",
    requiredOutputs: jobDeclaration,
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
  });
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
    [
      {
        name: "Line count",
        verify: "line-count",
        path: "lines.txt",
        expected: 2,
      },
    ],
    path.join(repo, "src"),
  )[0];
  check(
    fromSubdir?.status === "verified" && fromSubdir.value === 2,
    "a repo-relative line-count path is read from the repository root",
  );
  const brokenGit = path.join(outside, "broken-git");
  mkdirSync(brokenGit);
  writeFileSync(path.join(brokenGit, ".git"), "not a gitdir\n");
  writeFileSync(path.join(brokenGit, "lines.txt"), "one\ntwo\n");
  const wrongRoot = verifyRequiredOutputs(
    [
      {
        name: "Line count",
        verify: "line-count",
        path: "lines.txt",
        expected: 2,
      },
    ],
    brokenGit,
  )[0];
  check(
    wrongRoot?.status === "failed",
    "a git error cannot redirect a line-count read to a subdirectory",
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

  const oversized = path.join(repo, "oversized.txt");
  writeFileSync(oversized, "x".repeat(1024 * 1024 + 1));
  const tooLarge = verifyRequiredOutputs(
    [
      {
        name: "Changed files",
        verify: "changed-files",
        paths: ["oversized.txt"],
      },
    ],
    repo,
    { base, baseline },
  )[0];
  check(
    tooLarge?.status === "failed",
    "an oversized changed file fails closed without a large read",
  );

  const linkedTree = path.join(outside, "linked-worktree");
  git(["worktree", "add", "-q", linkedTree, "-b", "required-output-linked"]);
  const linkedBase = captureRequiredOutputBase({
    cwd: linkedTree,
    requiredOutputs: declaration,
  });
  const linkedBaseline = captureRequiredOutputBaseline({
    cwd: linkedTree,
    requiredOutputs: declaration,
  });
  writeFileSync(path.join(linkedTree, tracked), "linked change\n");
  const linkedResult = verifyRequiredOutputs(
    [{ ...declaration[0], paths: [tracked] }],
    linkedTree,
    { base: linkedBase, baseline: linkedBaseline },
  )[0];
  check(
    linkedResult?.status === "verified" && linkedResult.value?.includes(tracked) === true,
    "changed-file verification works in a linked worktree with pinned git metadata",
  );
  git(["worktree", "remove", "--force", linkedTree]);
} finally {
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "required-output-lines-"));
  try {
    writeFileSync(path.join(dir, "lines.txt"), "one\ntwo\n");
    const verified = verifyRequiredOutputs(
      [
        {
          name: "Line cap",
          verify: "line-count",
          path: "lines.txt",
          maxLines: 2,
        },
      ],
      dir,
    );
    check(verified[0]?.status === "verified", "the harness verifies a line count from the file");
    const failed = verifyRequiredOutputs(
      [
        {
          name: "Line cap",
          verify: "line-count",
          path: "lines.txt",
          maxLines: 1,
        },
      ],
      dir,
    );
    check(failed[0]?.status === "failed", "a harness-derived line-cap mismatch fails");
    const finalized = await finalizeRequiredOutputs(
      [
        {
          name: "Line cap",
          verify: "line-count",
          path: "lines.txt",
          maxLines: 1,
        },
      ],
      completedResult,
      { cwd: dir },
    );
    check(
      !finalized.ok && requiredOutputReportLine(finalized).includes("not verified"),
      "a harness-derived mismatch fails the dispatch as not verified",
    );
    check(
      describeOutcome(finalized).status.includes("not verified"),
      "the outcome headline does not mislabel a verification failure as missing",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "required-output-exclude-"));
  const excludedGit = (args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    excludedGit(["init", "-q"]);
    excludedGit(["config", "user.email", "t@example.com"]);
    excludedGit(["config", "user.name", "test"]);
    writeFileSync(path.join(dir, "tracked.txt"), "base\n");
    excludedGit(["add", "-A"]);
    excludedGit(["commit", "-q", "-m", "base"]);
    const declaration = [{ name: "Changed files", verify: "changed-files" as const, paths: [] }];
    const base = captureRequiredOutputBase({ cwd: dir, requiredOutputs: declaration });
    const baseline = captureRequiredOutputBaseline({ cwd: dir, requiredOutputs: declaration });
    writeFileSync(path.join(dir, "secret.txt"), "child write\n");
    writeFileSync(path.join(dir, ".git", "info", "exclude"), "secret.txt\n");
    const verified = verifyRequiredOutputs(declaration, dir, { base, baseline })[0];
    check(
      verified?.status === "failed" && verified.value?.includes("secret.txt") === true,
      "child-controlled exclude rules cannot hide a changed file",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

process.exit(failures === 0 ? 0 : 1);

#!/usr/bin/env bun
/** Harness-derived changed-file and line-count evidence, including hostile paths. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  captureRequiredOutputBase,
  verifyRequiredOutputs,
} from "../src/required-output-verification.ts";

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

const repo = mkdtempSync(path.join(tmpdir(), "required-output-git-"));
const outside = mkdtempSync(path.join(tmpdir(), "required-output-outside-"));
const git = (args: string[]): string =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

try {
  git(["init", "-q"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "test"]);
  mkdirSync(path.join(repo, "src"));
  const tracked = "src/tracked.ts";
  const spaced = "src/ leading .ts";
  const untracked = "src/new file.ts";
  writeFileSync(path.join(repo, tracked), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const base = git(["rev-parse", "HEAD"]).trim();
  const captured = captureRequiredOutputBase({
    cwd: repo,
    requiredOutputs: [{ name: "Changed files", verify: "changed-files" }],
  });
  check(captured === base, "the harness captures HEAD before the child can commit");

  writeFileSync(path.join(repo, tracked), "changed\n");
  writeFileSync(path.join(repo, spaced), "spaced\n");
  writeFileSync(path.join(repo, untracked), "new\n");
  const declaration = [
    { name: "Changed files", verify: "changed-files" as const, expected: [tracked, spaced, untracked] },
  ];
  const uncommitted = verifyRequiredOutputs(declaration, repo, { base })[0];
  check(
    uncommitted?.status === "verified" && uncommitted.value?.includes(spaced) === true,
    "changed-file verification includes untracked files and preserves legal spaces",
  );

  git(["add", "-A"]);
  git(["commit", "-q", "-m", "child work"]);
  const committed = verifyRequiredOutputs(declaration, repo, { base })[0];
  check(
    committed?.status === "verified" && committed.value?.includes(untracked) === true,
    "changed-file verification diffs against the pre-child base after a commit",
  );

  const lines = path.join(repo, "lines.txt");
  writeFileSync(lines, "one\ntwo\n");
  const line = verifyRequiredOutputs(
    [{ name: "Line count", verify: "line-count", path: "lines.txt", expected: 2 }],
    repo,
  )[0];
  check(line?.status === "verified" && line.value === 2, "the harness reads the line count itself");

  const escape = path.join(outside, "escape.txt");
  writeFileSync(escape, "one\ntwo\n");
  symlinkSync(escape, path.join(repo, "src", "escape.ts"));
  const linked = verifyRequiredOutputs(
    [{ name: "Line count", verify: "line-count", path: "src/escape.ts", expected: 2 }],
    repo,
  )[0];
  check(linked?.status === "failed", "a symlink cannot escape the dispatch tree");

  const marker = path.join(outside, "fsmonitor-ran");
  const hook = path.join(repo, "fsmonitor.sh");
  writeFileSync(hook, `#!/bin/sh\nprintf ran > ${JSON.stringify(marker)}\nexit 0\n`, { mode: 0o755 });
  git(["config", "--file", ".git/config", "core.fsmonitor", hook]);
  verifyRequiredOutputs([{ name: "Changed files", verify: "changed-files" }], repo, { base });
  check(!existsSync(marker), "git verification disables a child-configured fsmonitor hook");
} finally {
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}

process.exit(failures === 0 ? 0 : 1);

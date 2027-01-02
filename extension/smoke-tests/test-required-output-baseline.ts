#!/usr/bin/env bun
/** Changed-file evidence excludes the dispatch's pre-existing dirty state. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  captureRequiredOutputBaseline,
  verifyRequiredOutputs,
} from "../src/required-output-verification.ts";

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

const repo = mkdtempSync(path.join(tmpdir(), "required-output-baseline-"));
const git = (args: string[]): string =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

try {
  git(["init", "-q"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "test"]);
  mkdirSync(path.join(repo, "src"));
  writeFileSync(path.join(repo, "src/tracked.ts"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  writeFileSync(path.join(repo, "src/tracked.ts"), "pre-existing edit\n");
  writeFileSync(path.join(repo, "src/untracked.ts"), "pre-existing new file\n");

  const declaration = [
    { name: "Changed files", verify: "changed-files" as const, paths: [] },
    { name: "Changed files again", verify: "changed-files" as const, paths: [] },
  ];
  const baseline = captureRequiredOutputBaseline({
    cwd: repo,
    requiredOutputs: declaration,
  });
  check(baseline !== null && baseline !== undefined, "the pre-child baseline is captured");
  if (baseline !== null && baseline !== undefined) {
    const unchanged = verifyRequiredOutputs(declaration, repo, {
      base: baseline.head,
      baseline,
    });
    check(
      unchanged.every((row) => row.status === "verified" && row.value?.length === 0),
      "pre-existing tracked and untracked files are not child changes",
    );

    writeFileSync(path.join(repo, "src/tracked.ts"), "child edit\n");
    writeFileSync(path.join(repo, "src/untracked.ts"), "child edit to new file\n");
    writeFileSync(path.join(repo, "src/new.ts"), "new child file\n");
    const expected = ["src/tracked.ts", "src/untracked.ts", "src/new.ts"];
    const changedDeclaration = declaration.map((item) => ({ ...item, paths: expected }));
    const changed = verifyRequiredOutputs(changedDeclaration, repo, {
      base: baseline.head,
      baseline,
    });
    check(
      changed.every((row) => row.status === "verified" && row.value?.length === 3),
      "subsequent edits and new files are reported once per declaration item",
    );
  }
} finally {
  rmSync(repo, { recursive: true, force: true });
}

process.exit(failures === 0 ? 0 : 1);

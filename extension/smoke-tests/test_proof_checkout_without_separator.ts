#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discardsUncommittedWork } from "../src/bash-command-parser.ts";

const root = mkdtempSync(path.join(tmpdir(), "proof-checkout-separator-"));
const wt = path.join(root, "repo");
mkdirSync(path.join(wt, "src"), { recursive: true });
const git = (...args: string[]): void => {
  execFileSync("git", args, { cwd: wt, stdio: "ignore" });
};
try {
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(wt, "src", "a.ts"), "base a\n");
  writeFileSync(path.join(wt, "src", "b.ts"), "base b\n");
  git("add", "-A");
  git("-c", "user.name=review", "-c", "user.email=review@example.com", "commit", "-q", "-m", "base");
  writeFileSync(path.join(wt, "src", "a.ts"), "mutant a\n");
  writeFileSync(path.join(wt, "src", "b.ts"), "unrelated b\n");
  const command = `git -C ${wt} checkout HEAD src`;
  const refused = discardsUncommittedWork(command) !== undefined;
  if (!refused) execFileSync("git", ["-C", wt, "checkout", "HEAD", "src"], { stdio: "ignore" });
  assert.equal(
    readFileSync(path.join(wt, "src", "b.ts"), "utf8"),
    "unrelated b\n",
    "the allowed checkout restored another file in the directory",
  );
  assert.equal(refused, true, "the guard allowed a directory checkout without --");
} finally {
  rmSync(root, { recursive: true, force: true });
}

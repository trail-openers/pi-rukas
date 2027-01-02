import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discardsUncommittedWork } from "../extension/src/bash-command-parser.ts";
import { gitTestEnv } from "../extension/smoke-tests/lib/git-test-env.ts";

const root = mkdtempSync(path.join(tmpdir(), "proof-restore-xargs-directory2-"));
const wt = path.join(root, "repo");
mkdirSync(path.join(wt, "sub/package.json"), { recursive: true });
const env = gitTestEnv();
const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: wt, env, encoding: "utf8" }).trim();
const previous = process.cwd();

try {
  git("init", "-q", "-b", "main");
  git("config", "user.email", "proof@example.invalid");
  git("config", "user.name", "Proof");
  writeFileSync(path.join(wt, "safe.json"), "safe\n");
  writeFileSync(path.join(wt, "sub/package.json/a.json"), "a base\n");
  writeFileSync(path.join(wt, "sub/package.json/b.json"), "b base\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  writeFileSync(path.join(wt, "safe.json"), "mutant\n");
  writeFileSync(path.join(wt, "sub/package.json/a.json"), "a unrelated edit\n");
  writeFileSync(path.join(wt, "sub/package.json/b.json"), "b unrelated edit\n");

  const command =
    "git restore --source=HEAD -- safe.json; printf '%s\\n' restore --source=HEAD -- sub/package.json | xargs git";
  process.chdir(wt);
  const refused = discardsUncommittedWork(command);
  if (refused === undefined) execFileSync("sh", ["-c", command], { cwd: wt, env });
  assert.equal(readFileSync(path.join(wt, "sub/package.json/a.json"), "utf8"), "a unrelated edit\n");
  assert.equal(readFileSync(path.join(wt, "sub/package.json/b.json"), "utf8"), "b unrelated edit\n");
  console.log("the scoped restore and both unrelated directory entries survived");
} finally {
  process.chdir(previous);
  rmSync(root, { recursive: true, force: true });
}

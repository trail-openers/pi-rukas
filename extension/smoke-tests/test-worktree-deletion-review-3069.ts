#!/usr/bin/env bun
/** Round-one regressions for the #3069 worktree deletion guard and audit. */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { lay } from "../src/lean-direct-attempts-tree.ts";
import { recordWorktreeDeletion } from "../src/worktree-deletion-audit.ts";
import { registerDeletionGuard } from "../src/write-fence-deletion.ts";
import { fakePi, toolCall } from "./lib/write-fence-deletion-harness.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const parent = path.resolve(import.meta.dirname, "..", "..", "tmp", "issue-3069-review");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(path.join(parent, "review-"));
const repo = path.join(base, "repo");
mkdirSync(repo);
const git = (cwd: string, ...args: string[]): void => {
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
};
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.name", "test");
git(repo, "config", "user.email", "test@example.com");
writeFileSync(path.join(repo, "tracked.txt"), "tracked\n");
git(repo, "add", "tracked.txt");
git(repo, "commit", "-q", "-m", "base");
const own = path.join(repo, ".worktrees", "own");
const other = path.join(repo, ".worktrees", "other");
git(repo, "worktree", "add", "-q", "--detach", own, "HEAD");
git(repo, "worktree", "add", "-q", "--detach", other, "HEAD");
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
const sharedTmp = path.join(base, "tmp");
for (const dir of [scratch, childTmp, sharedTmp, path.join(own, "git"), path.join(other, "sub")])
  mkdirSync(dir, { recursive: true });
writeFileSync(path.join(other, "secret.txt"), "secret\n");
writeFileSync(path.join(other, "sub", "secret.txt"), "secret\n");
symlinkSync(path.join(other, "sub"), path.join(own, "link"), "dir");

const env = {
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_WRITE_ROOT: own,
  PI_ENSEMBLE_WRITE_REPO: repo,
  PI_ENSEMBLE_WRITE_SCRATCH: scratch,
  PI_ENSEMBLE_CHILD_TMP: childTmp,
  HOME: base,
  TMPDIR: sharedTmp,
};
const child = fakePi();
registerDeletionGuard(child, { env, cwd: own });

const hiddenSelector = `find git -exec env GIT_WORK_TREE=${other} git clean -fdx \\;`;
const hiddenResult = await toolCall(child, hiddenSelector);
assert(hiddenResult?.block === true, "a find start path named git cannot hide a foreign GIT_WORK_TREE");
const wrappedSelector = `find git -exec GIT_WORK_TREE=${own} sudo env GIT_WORK_TREE=${other} git clean -fdx \\;`;
const wrappedResult = await toolCall(child, wrappedSelector);
assert(wrappedResult?.block === true, "assignments before a wrapper cannot hide the effective env selector");
const unresolvedSelector = `find git -exec env GIT_WORK_TREE=$SELECTOR git clean -fdx \\;`;
const unresolvedResult = await toolCall(child, unresolvedSelector);
assert(unresolvedResult?.block === true, "an unresolved selector in find -exec is refused");

const symlinkResult = await toolCall(child, "rm -rf link/../secret.txt");
assert(symlinkResult?.block === true, "a relative symlink/.. operand is judged as the OS resolves it");

const recordsFrom = (root: string): Array<Record<string, unknown>> => {
  const file = path.join(root, ".pi", "work-state", "worktree-deletions.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};
const records = (): Array<Record<string, unknown>> => recordsFrom(repo);

recordWorktreeDeletion({
  role: "driver",
  command: "review-test.ts",
  target: `${own}/link/../secret.txt`,
  verdict: "allowed",
});
assert(
  records().some((record) => record.target === path.join(other, "secret.txt")),
  "the audit records the resolved attempted path rather than its lexical spelling",
);

const nested = path.join(repo, ".worktrees", "nested");
mkdirSync(path.join(nested, ".git"), { recursive: true });
writeFileSync(path.join(nested, "file"), "nested\n");
recordWorktreeDeletion({
  role: "driver",
  command: "review-test.ts",
  target: path.join(nested, "file"),
  verdict: "allowed",
});
assert(
  records().some((record) => record.target === path.join(nested, "file")),
  "a nested .git directory cannot capture a deletion in the outer .worktrees subtree",
);
assert(!existsSync(path.join(nested, ".pi", "work-state", "worktree-deletions.jsonl")), "the nested clone does not receive the outer audit row");

const driverNested = path.join(repo, ".worktrees", "driver-nested");
mkdirSync(path.join(driverNested, ".git"), { recursive: true });
writeFileSync(path.join(driverNested, "file"), "driver\n");
lay(new Map([["driver-nested/file", null]]), path.join(repo, ".worktrees"), ["driver-nested/file"]);
assert(
  records().some(
    (record) =>
      record.command === "lean-direct-attempts-tree.ts" &&
      record.target === path.join(driverNested, "file"),
  ),
  "a driver deletion without an explicit root is attributed to the outer repository",
);

const unmapped = path.join(base, "unmapped");
const unmappedTarget = path.join(unmapped, ".worktrees", "plain", "file");
mkdirSync(path.dirname(unmappedTarget), { recursive: true });
mkdirSync(path.join(unmapped, ".pi"));
writeFileSync(unmappedTarget, "plain\n");
recordWorktreeDeletion({
  role: "driver",
  command: "review-test.ts",
  target: unmappedTarget,
  verdict: "allowed",
});
assert(
  recordsFrom(unmapped).some((record) => record.target === unmappedTarget),
  "a .worktrees deletion is attributed even without git metadata",
);

const gitDir = path.join(repo, ".git");
const savedGitDir = path.join(repo, ".git-save");
renameSync(gitDir, savedGitDir);
const ops = fakePi();
registerDeletionGuard(ops, {
  env: { ...env, PI_ENSEMBLE_ROLE: "ops", PI_ENSEMBLE_WRITE_ROOT: undefined },
  cwd: repo,
});
const missingRootResult = await toolCall(ops, `rm -rf ${other}/secret.txt`);
assert(missingRootResult?.block === true, "losing the main .git directory cannot open .worktrees deletion");
assert(
  records().some(
    (record) =>
      record.target === path.join(other, "secret.txt") &&
      record.command === `rm -rf ${other}/secret.txt` &&
      record.verdict === "refused",
  ),
  "the missing-repository refusal is attributed",
);
renameSync(savedGitDir, gitDir);

const findCommand = `find -L ${own} -name secret.txt -delete`;
const findResult = await toolCall(child, findCommand);
if (findResult === undefined)
  execFileSync("bash", ["-c", findCommand], { cwd: own, stdio: ["ignore", "pipe", "pipe"] });
assert(existsSync(path.join(other, "sub", "secret.txt")), "find -L cannot delete through a foreign symlink");
assert(findResult?.block === true, "a symlink-following find deletion is refused");

const templateCommand = "node -e 'require(\"fs\").rmSync(`" + other + "`, {recursive:true}); console.log(\"tracked.txt\")'";
const templateResult = await toolCall(child, templateCommand);
if (templateResult === undefined)
  execFileSync("bash", ["-c", templateCommand], { cwd: own, stdio: ["ignore", "pipe", "pipe"] });
assert(existsSync(other), "a static template literal cannot delete a foreign worktree");
assert(templateResult?.block === true, "a static template literal deletion is refused");

rmSync(base, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);

#!/usr/bin/env bun
/** Regression rows for the #3069 deletion-guard review findings. */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { resetWorktreeToBase } from "../src/lean/specify-reset.ts";
import { resetGateTree } from "../src/lean-direct-tree.ts";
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

const parent = path.resolve("tmp/issue-3069-review");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(path.join(parent, "repair-"));
process.on("exit", () => rmSync(base, { recursive: true, force: true }));
const repo = path.join(base, "repo");
mkdirSync(repo);
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.name", "test");
git(repo, "config", "user.email", "test@example.com");
writeFileSync(path.join(repo, "tracked"), "tracked\n");
git(repo, "add", "tracked");
git(repo, "commit", "-q", "-m", "base");
const head = git(repo, "rev-parse", "HEAD");
const own = path.join(repo, ".worktrees", "own");
const other = path.join(repo, ".worktrees", "other");
git(repo, "worktree", "add", "-q", "--detach", own, head);
git(repo, "worktree", "add", "-q", "--detach", other, head);
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
const home = path.join(base, "home");
const tmp = path.join(base, "tmp");
for (const dir of [scratch, childTmp, home, tmp]) mkdirSync(dir);
const env = {
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_WRITE_ROOT: own,
  PI_ENSEMBLE_WRITE_REPO: repo,
  PI_ENSEMBLE_WRITE_SCRATCH: scratch,
  PI_ENSEMBLE_CHILD_TMP: childTmp,
  HOME: home,
  TMPDIR: tmp,
};
const child = fakePi();
registerDeletionGuard(child, { env, cwd: own });

const chdirCommand = `env -C ${other} git worktree remove --force .`;
const chdirResult = await toolCall(child, chdirCommand);
if (chdirResult === undefined) execFileSync("bash", ["-c", chdirCommand], { cwd: own });
assert(existsSync(other), "env -C must not remove a foreign worktree");
assert(chdirResult?.block === true, "env -C is judged in its actual working directory");
const attachedChdirCommand = `env -C${other} git worktree remove --force .`;
const attachedChdirResult = await toolCall(child, attachedChdirCommand);
if (attachedChdirResult === undefined)
  execFileSync("bash", ["-c", attachedChdirCommand], { cwd: own });
assert(existsSync(other), "an attached env -C directory cannot hide a foreign worktree");
assert(attachedChdirResult?.block === true, "attached env -C is judged in its actual directory");

const unsetCommand = `export GIT_WORK_TREE=${own}; cd ${other} && env -u GIT_WORK_TREE git worktree remove --force .`;
const unsetResult = await toolCall(child, unsetCommand);
if (unsetResult === undefined) execFileSync("bash", ["-c", unsetCommand], { cwd: own });
assert(existsSync(other), "env -u must not leave a stale GIT_WORK_TREE");
assert(unsetResult?.block === true, "env -u cannot hide a foreign worktree removal");
const ownUnsetResult = await toolCall(
  child,
  `export GIT_WORK_TREE=${own}; env -u GIT_WORK_TREE git -C ${own} worktree remove --force .`,
);
assert(ownUnsetResult === undefined, "env -u still permits the owning lane's own removal");

rmSync(path.join(other, ".git"));
const ops = fakePi();
registerDeletionGuard(ops, {
  env: { PI_ENSEMBLE_ROLE: "ops", HOME: home, TMPDIR: tmp },
  cwd: base,
});
const missingMarkerCommand = `rm -rf ${other}`;
const missingMarkerResult = await toolCall(ops, missingMarkerCommand);
if (missingMarkerResult === undefined)
  execFileSync("bash", ["-c", missingMarkerCommand], { cwd: base });
assert(existsSync(other), "a registered worktree survives removal of its .git marker");
assert(missingMarkerResult?.block === true, "a missing marker cannot bypass worktree protection");

const untracked = path.join(own, "child-output");
writeFileSync(untracked, "delete me\n");
await resetWorktreeToBase(execp, own, head, "", undefined, true);
assert(!existsSync(untracked), "the reset fixture exercises git clean");
const gatedOutput = path.join(own, "gate-output");
writeFileSync(gatedOutput, "delete me too\n");
await resetGateTree(execp, own, head);
assert(!existsSync(gatedOutput), "the gate fixture exercises its clean too");
const log = path.join(repo, ".pi", "work-state", "worktree-deletions.jsonl");
assert(existsSync(log), "driver git-clean deletion leaves an attribution record");
const records = readFileSync(log, "utf8")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => JSON.parse(line) as Record<string, unknown>);
for (const command of ["lean/specify-reset.ts", "lean-direct-tree.ts"]) {
  assert(
    records.some(
      (record) =>
        record.role === "driver" &&
        record.command === command &&
        typeof record.target === "string" &&
        record.target.startsWith(own),
    ),
    `driver git-clean deletion is attributed to ${command}`,
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);

#!/usr/bin/env bun
/** Issue #3069: protect shared worktrees and make every .worktrees deletion attributable. */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { lay } from "../src/lean-direct-attempts-tree.ts";
import { closeScratch, openScratch, sweepScratch } from "../src/lean-direct-proof-review-tree.ts";
import { removeReviewerTree } from "../src/reviewer-tree.ts";
import { worktreeRemove } from "../src/worktree.ts";
import { firstDeletionOutside, registerDeletionGuard } from "../src/write-fence-deletion.ts";
import { depsWith } from "./lib/lean-review-fixtures.ts";
import { fakePi, toolCall } from "./lib/write-fence-deletion-harness.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const parent = path.resolve(import.meta.dirname, "..", "..", "tmp", "issue-3069");
mkdirSync(parent, { recursive: true });
const base = mkdtempSync(path.join(parent, "worktrees-"));
const repo = path.join(base, "repo");
mkdirSync(repo);
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.name", "test");
git(repo, "config", "user.email", "test@example.com");
writeFileSync(path.join(repo, "tracked.txt"), "tracked\n");
git(repo, "add", "tracked.txt");
git(repo, "commit", "-q", "-m", "base");
const own = path.join(repo, ".worktrees", "own");
const other = path.join(repo, ".worktrees", "other");
const outside = path.join(repo, "hand-tree");
for (const tree of [own, other, outside])
  git(repo, "worktree", "add", "-q", "--detach", tree, "HEAD");
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
const sharedTmp = path.join(base, "tmp");
mkdirSync(path.join(own, "scratch"), { recursive: true });
mkdirSync(scratch);
mkdirSync(childTmp);
mkdirSync(sharedTmp);
writeFileSync(path.join(other, "secret.txt"), "never write this into the audit log\n");
const outsideHead = git(outside, "rev-parse", "HEAD");

const host = { HOME: base, TMPDIR: sharedTmp };
const opsEnv = {
  PI_ENSEMBLE_ROLE: "ops",
  ...host,
};
const ownEnv = {
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_WRITE_ROOT: own,
  PI_ENSEMBLE_WRITE_SCRATCH: scratch,
  PI_ENSEMBLE_CHILD_TMP: childTmp,
  ...host,
};
const outsideEnv = { ...ownEnv, PI_ENSEMBLE_WRITE_ROOT: outside };

const ops = fakePi();
registerDeletionGuard(ops, { env: opsEnv, cwd: repo });
const developer = fakePi();
registerDeletionGuard(developer, { env: ownEnv, cwd: own });
const outsideDeveloper = fakePi();
registerDeletionGuard(outsideDeveloper, { env: outsideEnv, cwd: outside });

const rootCommand = `rm -rf ${repo}/.worktrees`;
const otherCommand = `rm -rf ${other}`;
const ownCommand = `rm -rf ${own}`;
const ownScratchCommand = `rm -rf ${own}/scratch`;
const outsideCommand = `rm -rf ${outside}`;
const rootResult = await toolCall(ops, rootCommand);
const otherResult = await toolCall(ops, otherCommand);
const ownResult = await toolCall(developer, ownCommand);
const ownScratchResult = await toolCall(developer, ownScratchCommand);
if (ownScratchResult === undefined) execFileSync("bash", ["-c", ownScratchCommand], { cwd: own });
const ownGitResult = await toolCall(developer, `git -C ${repo} worktree remove --force ${own}`);
const selectorResult = await toolCall(
  developer,
  `git --git-dir=${repo}/.git --work-tree=${repo} worktree remove --force .worktrees/other`,
);
const gitDirResult = await toolCall(
  developer,
  `git --git-dir=${repo}/.git worktree remove --force .worktrees/other`,
);
const environmentResult = await toolCall(
  developer,
  `GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo} git worktree remove --force .worktrees/other`,
);
const splitEnvironmentResult = await toolCall(
  developer,
  `env -S 'git worktree remove --force ${other}'`,
);
const cleanEnvironmentResult = await toolCall(
  developer,
  `GIT_WORK_TREE=${other} git clean -fdx`,
);
const ownCleanEnvironmentResult = await toolCall(
  developer,
  `GIT_WORK_TREE=${own} git clean -fdx`,
);
const configResult = await toolCall(
  developer,
  `git -c core.worktree=${repo} worktree remove --force .worktrees/other`,
);
const execPathResult = await toolCall(
  developer,
  `git --exec-path /tmp worktree remove --force ${other}`,
);
const cleanConfigResult = await toolCall(
  developer,
  `git -c core.worktree=${other} git clean -fdx`,
);
const outsideResult = await toolCall(outsideDeveloper, outsideCommand);
const outsideOpsResult = await toolCall(ops, outsideCommand);
const interpreterResult = await toolCall(
  ops,
  `node -e 'require("fs").rmSync("${other}", {recursive: true})'`,
);
const wedged = fakePi();
registerDeletionGuard(wedged, {
  env: opsEnv,
  cwd: repo,
  execFn: async () => {
    throw new Error("git is wedged");
  },
});
const wedgedResult = await toolCall(wedged, otherCommand);
const emptyListing = fakePi();
registerDeletionGuard(emptyListing, {
  env: opsEnv,
  cwd: repo,
  execFn: async () => ({ stdout: "" }),
});
const emptyListingResult = await toolCall(emptyListing, outsideCommand);
const exportedSelectorResult = await toolCall(
  developer,
  `export GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; git worktree remove --force .worktrees/other`,
);
const assignedSelectorResult = await toolCall(
  developer,
  `GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; git worktree remove --force .worktrees/other`,
);
const xargsGitResult = await toolCall(
  ops,
  `printf '${other}\\n' | xargs git worktree remove --force`,
);
const xargsGitPlaceholderResult = await toolCall(
  ops,
  `printf '${other}\\n' | xargs git worktree remove --force {}`,
);
const nonGitOps = fakePi();
registerDeletionGuard(nonGitOps, {
  env: { ...opsEnv, PI_ENSEMBLE_WRITE_ROOT: repo },
  cwd: base,
});
const nonGitOpsResult = await toolCall(nonGitOps, otherCommand);
const blockedRepo = path.join(base, "audit-blocked");
const blockedOwn = path.join(blockedRepo, ".worktrees", "own");
mkdirSync(blockedRepo, { recursive: true });
mkdirSync(path.join(blockedRepo, ".git"));
mkdirSync(blockedOwn, { recursive: true });
writeFileSync(path.join(blockedRepo, ".pi"), "not a directory");
const blocked = fakePi();
registerDeletionGuard(blocked, {
  env: { ...ownEnv, PI_ENSEMBLE_WRITE_ROOT: blockedOwn },
  cwd: blockedOwn,
  repoRoot: blockedRepo,
  execFn: async () => ({
    stdout: `worktree ${blockedRepo}\\nworktree ${blockedOwn}\\n`,
  }),
});
const blockedResult = await toolCall(blocked, `rm -rf ${blockedOwn}`);
let driverAuditRefused = false;
try {
  closeScratch(blockedOwn);
} catch {
  driverAuditRefused = true;
}
const protectedCommands = [
  `rmdir ${other}`,
  `unlink ${other}/secret.txt`,
  `shred ${other}/secret.txt`,
  `find ${other} -delete`,
  `find ${repo}/.worktrees -maxdepth 1 -print0 | xargs -0 -r rm -rf`,
  `git -C ${repo} worktree remove --force ${other}`,
  `git --git-dir=${repo}/.git --work-tree=${repo} worktree remove --force .worktrees/other`,
];
const protectedResults = [];
for (const command of protectedCommands) protectedResults.push(await toolCall(ops, command));
const bareCommand = `cd ${other} && rm -rf`;
const bareResult = await toolCall(ops, bareCommand);
mkdirSync(path.join(repo, "node_modules"));
const nodeModulesResult = await toolCall(ops, `rm -rf ${repo}/node_modules`);
assert(rootResult?.block === true, "the .worktrees root is refused even for an ops child");
assert(
  firstDeletionOutside(rootCommand, {
    cwd: repo,
    labels: [repo],
    allowed: [repo],
  })?.reason.includes(".worktrees") === true,
  "the synchronous judgement also protects .worktrees without an env repo root",
);
assert(otherResult?.block === true, "another lane's registered worktree is refused");
assert(
  !rootResult?.reason.includes(`${repo}/.worktrees`) && !otherResult?.reason.includes(other),
  "refusals keep targets out of the public handoff",
);
assert(ownResult === undefined, "the owning lane may remove its own worktree");
assert(ownScratchResult === undefined, "the owning lane may clean inside its own worktree");
assert(!existsSync(path.join(own, "scratch")), "the allowed own-lane deletion really ran");
assert(ownGitResult === undefined, "the owning lane may remove its own worktree through git");
assert(
  selectorResult?.block === true,
  "a git work-tree selector cannot make a foreign relative removal look in-tree",
);
assert(
  gitDirResult?.block === true,
  "a git-dir selector cannot make a foreign relative removal look in-tree",
);
assert(
  environmentResult?.block === true,
  "shell git selectors cannot make a foreign relative removal look in-tree",
);
assert(
  splitEnvironmentResult?.block === true,
  "env split-string cannot hide a foreign worktree removal",
);
assert(
  cleanEnvironmentResult?.block === true,
  "GIT_WORK_TREE cannot redirect a clean into another lane",
);
assert(
  ownCleanEnvironmentResult === undefined,
  "GIT_WORK_TREE still permits cleaning the child's own tree",
);
assert(configResult?.block === true, "core.worktree cannot redirect a relative removal");
assert(
  execPathResult?.block === true,
  "an unrecognised valued git option cannot hide worktree remove",
);
assert(cleanConfigResult?.block === true, "core.worktree cannot redirect a clean");
assert(outsideResult === undefined, "an owning lane may remove its worktree outside .worktrees");
assert(
  outsideOpsResult?.block === true,
  "an ops child cannot remove another lane's worktree outside .worktrees",
);
assert(
  interpreterResult?.block === true,
  "an interpreter one-liner cannot bypass the worktree rule",
);
assert(
  protectedResults.every((result) => result?.block === true),
  "rmdir, unlink, shred, find -delete, xargs and git worktree remove cannot bypass the rule",
);
assert(bareResult?.block === true, "a target-less remover is refused inside a foreign worktree");
assert(
  nodeModulesResult === undefined,
  `ops can still remove an ordinary directory in the checkout (${JSON.stringify(nodeModulesResult)})`,
);
assert(
  wedgedResult?.block === true && wedgedResult.reason.includes("listing"),
  "an unavailable registered-worktree listing fails closed",
);
assert(
  emptyListingResult?.block === true && emptyListingResult.reason.includes("listing"),
  "an empty registered-worktree listing is not treated as permission to delete",
);
assert(
  exportedSelectorResult?.block === true,
  "exported git selectors cannot change a later removal's target",
);
assert(
  assignedSelectorResult?.block === true,
  "persistent shell assignments cannot change a later removal's target",
);
assert(
  xargsGitResult?.block === true && xargsGitPlaceholderResult?.block === true,
  "xargs cannot supply an unjudged path to git worktree remove",
);
assert(
  nonGitOpsResult?.block === true,
  "a non-git ops cwd cannot disable .worktrees protection",
);
assert(
  blockedResult?.block === true && blockedResult.reason.includes("attribution"),
  "an attribution failure refuses the child deletion",
);
assert(
  driverAuditRefused && existsSync(blockedOwn),
  "an attribution failure aborts a driver deletion before it removes anything",
);
assert(
  git(outside, "rev-parse", "HEAD") === outsideHead,
  "the outside worktree fixture is still registered",
);

rmSync(scratch, { recursive: true, force: true });
const logFile = path.join(repo, ".pi", "work-state", "worktree-deletions.jsonl");
const readRecords = (): Array<Record<string, unknown>> =>
  existsSync(logFile)
    ? readFileSync(logFile, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
const records = readRecords();
const recordFor = (target: string, verdict: string) =>
  records.find((record) => record.target === target && record.verdict === verdict);
for (const [target, verdict, role] of [
  [path.join(repo, ".worktrees"), "refused", "ops"],
  [other, "refused", "ops"],
  [own, "allowed", "developer"],
  [path.join(own, "scratch"), "allowed", "developer"],
] as const) {
  const record = recordFor(target, verdict);
  assert(record !== undefined, `${verdict} deletion of ${path.basename(target)} is recorded`);
  assert(
    record?.role === role && typeof record.command === "string",
    "the record carries role and command",
  );
  assert(
    typeof record?.timestamp === "string" && !Number.isNaN(Date.parse(record.timestamp as string)),
    "the record has a UTC timestamp",
  );
}
assert(
  records.some(
    (record) =>
      record.command === bareCommand && record.target === other && record.verdict === "refused",
  ),
  "a target-less deletion attempt is attributed to its .worktrees cwd",
);
assert(
  !existsSync(logFile) ||
    !readFileSync(logFile, "utf8").includes("never write this into the audit log"),
  "the audit never contains deleted file contents",
);

const driverTree = path.join(repo, ".worktrees", "driver-scratch");
const driverMain = `${driverTree}.main`;
mkdirSync(driverTree, { recursive: true });
mkdirSync(driverMain);
git(driverMain, "init", "-q", "-b", "main");
closeScratch(driverTree);
const openTree = path.join(repo, ".worktrees", "open-scratch");
mkdirSync(openTree, { recursive: true });
mkdirSync(`${openTree}.main`);
await openScratch(
  depsWith({
    exec: async () => {
      throw new Error("stop after the scratch cleanup");
    },
  }),
  repo,
  openTree,
  "HEAD",
);
const reviewerTree = path.join(repo, ".worktrees", "reviewer-scratch");
mkdirSync(reviewerTree, { recursive: true });
await removeReviewerTree(async () => ({ stdout: "" }), repo, reviewerTree, path.join(repo, ".git"));
const sweepTree = path.join(repo, ".worktrees", "lean-7-proof-100");
mkdirSync(sweepTree, { recursive: true });
mkdirSync(`${sweepTree}.main`);
await sweepScratch(depsWith({ exec: async () => ({ stdout: "" }) }), repo, 7, 200);
const genericTree = path.join(repo, ".worktrees", "generic");
await worktreeRemove(async () => ({ stdout: "" }), repo, "generic", true);
const attemptTree = path.join(repo, ".worktrees", "attempt");
mkdirSync(attemptTree);
git(attemptTree, "init", "-q", "-b", "main");
lay(new Map([["file", null]]), attemptTree, ["file"]);
const driverRecords = readRecords();
for (const [command, target] of [
  ["lean-direct-proof-review-tree.ts", driverTree],
  ["lean-direct-proof-review-tree.ts", driverMain],
  ["lean-direct-proof-review-tree.ts", openTree],
  ["lean-direct-proof-review-tree.ts", `${openTree}.main`],
  ["reviewer-tree.ts", reviewerTree],
  ["lean-direct-proof-review-tree.ts", sweepTree],
  ["lean-direct-attempts-tree.ts", path.join(attemptTree, "file")],
  ["worktree.ts", genericTree],
] as const) {
  assert(
    driverRecords.some(
      (record) =>
        record.command === command &&
        record.target === target &&
        record.role === "driver" &&
        record.verdict === "allowed",
    ),
    `driver deletion from ${command} is recorded`,
  );
}

rmSync(base, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);

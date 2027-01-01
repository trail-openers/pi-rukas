#!/usr/bin/env bun
/** Issue #3069: shared worktree deletion protection and durable attribution. */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { lay } from "../src/lean-direct-attempts-tree.ts";
import { closeScratch, layChecks, openScratch, sweepScratch } from "../src/lean-direct-proof-review-tree.ts";
import { normaliseBuild } from "../src/lean/build-normalise.ts";
import { createRun } from "../src/lean/state.ts";
import { writeCaptured } from "../src/lean/specify-reset.ts";
import { probeTierAtBase } from "../src/lean/verify-baseline.ts";
import { runProjectSuite, withShellTier } from "../src/lean/verify-roster-command.ts";
import { runEditedBaseVersions } from "../src/lean/verify-roster-edited.ts";
import { buildProjectRoster } from "../src/lean/verify-roster.ts";
import { startsFresh } from "../src/lean-refused-tree.ts";
import { trustSetup } from "../src/merge-check/deps.ts";
import { openPlanBase } from "../src/plan-base-tree.ts";
import { removeReviewerTree } from "../src/reviewer-tree.ts";
import { worktreeRemove } from "../src/worktree.ts";
import { firstDeletionOutside, registerDeletionGuard } from "../src/write-fence-deletion.ts";
import { withEnv } from "./lib/env-scope.ts";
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

const host = { HOME: base, TMPDIR: sharedTmp };
const opsEnv = { PI_ENSEMBLE_ROLE: "ops", PI_ENSEMBLE_WRITE_REPO: repo, ...host };
const ownEnv = {
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_WRITE_ROOT: own,
  PI_ENSEMBLE_WRITE_REPO: repo,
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
const foreignGitResult = await toolCall(developer, `git -C ${repo} worktree remove --force ${other}`);
const exportedCommand = `export GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; git worktree remove --force .worktrees/other`;
const exportedResult = await toolCall(developer, exportedCommand);
const exportedSubshellResult = await toolCall(
  developer,
  `export GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; (git worktree remove --force .worktrees/other)`,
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
const hung = fakePi();
registerDeletionGuard(hung, {
  env: opsEnv,
  cwd: repo,
  execFn: () => new Promise<{ stdout: string }>(() => {}),
  listingTimeoutMs: 10,
});
const hungResult = await toolCall(hung, otherCommand);
const protectedCommands = [
  `rmdir ${other}`,
  `unlink ${other}/secret.txt`,
  `shred ${other}/secret.txt`,
  `find ${other} -delete`,
  `find ${repo}/.worktrees -maxdepth 1 -print0 | xargs -0 -r rm -rf`,
  `find ${other} -exec git worktree remove --force ${other} \\;`,
  `find ${other} -exec git clean -fdx \\;`,
  `git --git-dir=${repo}/.git --work-tree=${repo} worktree remove --force .worktrees/other`,
  `git --git-dir=${repo}/.git clean -fdx`,
];
const protectedResults = [];
for (const command of protectedCommands) protectedResults.push(await toolCall(ops, command));
const bareCommand = `cd ${other} && rm -rf`;
const bareResult = await toolCall(ops, bareCommand);
const emptyListing = fakePi();
registerDeletionGuard(emptyListing, {
  env: opsEnv,
  cwd: repo,
  execFn: async () => ({ stdout: "" }),
});
const emptyListingResult = await toolCall(emptyListing, outsideCommand);
const nonGitOps = fakePi();
registerDeletionGuard(nonGitOps, {
  env: { ...opsEnv, PI_ENSEMBLE_WRITE_ROOT: repo },
  cwd: base,
});
const nonGitOpsResult = await toolCall(nonGitOps, otherCommand);
const ownCleanResult = await toolCall(developer, `GIT_WORK_TREE=${own} git clean -fdx`);
const ownExportedCleanResult = await toolCall(
  developer,
  `export GIT_DIR=${repo}/.git GIT_WORK_TREE=${own}; git clean -fdx`,
);
const foreignCleanResult = await toolCall(developer, `GIT_WORK_TREE=${other} git clean -fdx`);
mkdirSync(path.join(repo, "node_modules"));
const nodeModulesResult = await toolCall(ops, `rm -rf ${repo}/node_modules`);
git(repo, "config", "core.worktree", other);
const redirectedClean = await toolCall(developer, `git -C ${own} clean -fdx`);
const redirectedRemove = await toolCall(
  developer,
  `git -C ${own} worktree remove --force .worktrees/other`,
);
git(repo, "config", "--unset", "core.worktree");
assert(rootResult?.block === true, "the .worktrees root is refused even for an ops child");
assert(
  firstDeletionOutside(rootCommand, { cwd: repo, labels: [repo], allowed: [repo] })?.reason.includes(
    ".worktrees",
  ) === true,
  "the synchronous judgement also protects .worktrees",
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
const ownExportedResult = await toolCall(
  developer,
  `export GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; git worktree remove --force .worktrees/own`,
);
assert(ownExportedResult === undefined, "literal exported Git selectors still allow the owned tree");
assert(foreignGitResult?.block === true, "git worktree remove cannot bypass ownership");
assert(exportedResult?.block === true && exportedSubshellResult?.block === true, "exported Git selectors cannot bypass ownership, including in a subshell");
assert(outsideResult === undefined, "an owning lane may remove its worktree outside .worktrees");
assert(outsideOpsResult?.block === true, "ops cannot remove another lane's outside worktree");
assert(interpreterResult?.block === true, "an interpreter one-liner cannot bypass the rule");
assert(wedgedResult?.block === true && wedgedResult.reason.includes("listing"), "an unavailable listing fails closed");
assert(hungResult?.block === true && hungResult.reason.includes("listing"), "a hung listing times out fail-closed");
assert(protectedResults.every((result) => result?.block === true), "removers, find/xargs and git selectors cannot bypass the rule");
assert(bareResult?.block === true, "a target-less remover is refused inside a foreign worktree");
assert(emptyListingResult?.block === true && emptyListingResult.reason.includes("listing"), "an empty listing is not permission to delete");
assert(nonGitOpsResult?.block === true, "a non-git ops cwd cannot disable protection");
assert(
  ownCleanResult === undefined && ownExportedCleanResult === undefined && foreignCleanResult?.block === true,
  "Git work-tree selectors cannot redirect cleaning",
);
assert(nodeModulesResult === undefined, "ops can still remove an ordinary checkout directory");
assert(
  redirectedClean?.block === true && redirectedRemove?.block === true,
  "core.worktree cannot redirect a -C deletion",
);

const logFile = path.join(repo, ".pi", "work-state", "worktree-deletions.jsonl");
const readRecordsFrom = (file: string): Array<Record<string, unknown>> =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
const readRecords = (): Array<Record<string, unknown>> => readRecordsFrom(logFile);
const records = readRecords();
for (const [target, verdict, role] of [
  [path.join(repo, ".worktrees"), "refused", "ops"],
  [other, "refused", "ops"],
  [own, "allowed", "developer"],
  [path.join(own, "scratch"), "allowed", "developer"],
] as const) {
  const record = records.find((item) => item.target === target && item.verdict === verdict);
  assert(record !== undefined, `${verdict} deletion of ${path.basename(target)} is recorded`);
  assert(
    record?.role === role && typeof record.command === "string" &&
      typeof record.timestamp === "string" && !Number.isNaN(Date.parse(record.timestamp)),
    "the record carries time, role, command and target",
  );
}
assert(
  records.some(
    (record) => record.command === bareCommand && record.target === other && record.verdict === "refused",
  ),
  "a target-less deletion attempt is attributed to its worktree cwd",
);
const exportedRecords = records.filter((record) => record.command === exportedCommand);
assert(
  exportedRecords.length > 0 &&
    exportedRecords.every((record) => record.target === other && record.verdict === "refused"),
  "a Git-selector command attributes only its literal worktree target",
);
assert(
  !existsSync(logFile) || !readFileSync(logFile, "utf8").includes("never write this into the audit log"),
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

const planOrigin = path.join(base, "plan-origin.git");
const planRepo = path.join(base, "plan-repo");
const planSeed = path.join(base, "plan-seed");
const externalAdmin = path.join(base, "plan-admin");
git(base, "init", "--bare", "-q", "-b", "main", planOrigin);
git(base, "init", "-q", "-b", "main", planSeed);
writeFileSync(path.join(planSeed, "tracked.txt"), "plan\n");
git(planSeed, "add", "tracked.txt");
git(planSeed, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "base");
git(planSeed, "remote", "add", "origin", planOrigin);
git(planSeed, "push", "-q", "origin", "main");
git(base, "clone", "-q", "--separate-git-dir", externalAdmin, planOrigin, planRepo);
const planAdmin = path.join(planRepo, ".worktrees", "admin");
mkdirSync(path.dirname(planAdmin), { recursive: true });
renameSync(externalAdmin, planAdmin);
writeFileSync(path.join(planRepo, ".git"), `gitdir: ${planAdmin}\n`);
git(planRepo, "remote", "set-head", "origin", "main");
const planBase = await withEnv({ PI_ENSEMBLE_PLAN_CACHE: "1" }, () =>
  openPlanBase(planRepo),
);
const planTarget = planBase.readRoot;
await planBase.release();

const driverRecords = readRecords();
driverRecords.push(...readRecordsFrom(path.join(planRepo, ".pi", "work-state", "worktree-deletions.jsonl")));
for (const [command, target] of [
  ["lean-direct-proof-review-tree.ts", driverTree],
  ["lean-direct-proof-review-tree.ts", driverMain],
  ["lean-direct-proof-review-tree.ts", openTree],
  ["lean-direct-proof-review-tree.ts", `${openTree}.main`],
  ["reviewer-tree.ts", reviewerTree],
  ["lean-direct-proof-review-tree.ts", sweepTree],
  ["lean-direct-attempts-tree.ts", path.join(attemptTree, "file")],
  ["worktree.ts", genericTree],
  ["plan-base-tree.ts", planTarget],
] as const) {
  assert(
    driverRecords.some(
      (record) =>
        record.command === command && record.target === target && record.role === "driver" &&
        record.verdict === "allowed",
    ),
    `driver deletion from ${command} is recorded`,
  );
}

const blockedPlan = await withEnv({ PI_ENSEMBLE_PLAN_CACHE: "1" }, () =>
  openPlanBase(planRepo),
);
const blockedPlanTarget = blockedPlan.readRoot;
renameSync(path.join(planRepo, ".pi"), path.join(planRepo, ".pi-save"));
writeFileSync(path.join(planRepo, ".pi"), "not a directory");
let planAuditRefused = false;
try {
  await blockedPlan.release();
} catch {
  planAuditRefused = true;
}
assert(planAuditRefused && existsSync(blockedPlanTarget), "plan attribution failure propagates and preserves the tree");
rmSync(path.join(planRepo, ".pi"), { force: true });
renameSync(path.join(planRepo, ".pi-save"), path.join(planRepo, ".pi"));

const blockedRepo = path.join(base, "audit-blocked");
const blockedOwn = path.join(blockedRepo, ".worktrees", "own");
mkdirSync(blockedRepo, { recursive: true });
mkdirSync(path.join(blockedRepo, ".git"));
mkdirSync(blockedOwn, { recursive: true });
writeFileSync(path.join(blockedRepo, ".pi"), "not a directory");
const blocked = fakePi();
registerDeletionGuard(blocked, {
  env: { ...ownEnv, PI_ENSEMBLE_WRITE_ROOT: blockedOwn, PI_ENSEMBLE_WRITE_REPO: blockedRepo },
  cwd: blockedOwn,
  repoRoot: blockedRepo,
  execFn: async () => ({ stdout: `worktree ${blockedRepo}\nworktree ${blockedOwn}\n` }),
});
const blockedResult = await toolCall(blocked, `rm -rf ${blockedOwn}`);
let driverAuditRefused = false;
try {
  closeScratch(blockedOwn);
} catch {
  driverAuditRefused = true;
}
assert(blockedResult?.block === true && blockedResult.reason.includes("attribution"), "an attribution failure refuses the child deletion");
assert(driverAuditRefused && existsSync(blockedOwn), "an attribution failure aborts a driver deletion");
let reviewerAuditRefused = false;
try {
  await removeReviewerTree(async () => ({ stdout: "" }), blockedRepo, blockedOwn, path.join(blockedRepo, ".git"));
} catch {
  reviewerAuditRefused = true;
}
assert(reviewerAuditRefused && existsSync(blockedOwn), "reviewer attribution failure propagates and preserves the tree");

// Every other instrumented driver deletion path, driven through its public entry point.
writeFileSync(path.join(repo, "gone.txt"), "base\n");
mkdirSync(path.join(repo, "tests"), { recursive: true });
writeFileSync(path.join(repo, "tests", "a.test.ts"), "test\n");
writeFileSync(
  path.join(repo, "report-runner.js"),
  'require("fs").writeFileSync(process.argv[2], "<testsuite><testcase classname=\\"a.test.ts\\" name=\\"test\\"></testcase></testsuite>");\n',
);
git(repo, "add", "gone.txt", "tests/a.test.ts", "report-runner.js");
git(repo, "commit", "-q", "-m", "driver fixture base");
const driverBase = git(repo, "rev-parse", "HEAD");
git(repo, "rm", "-q", "gone.txt");
git(repo, "commit", "-q", "-m", "driver fixture head");
const driverHead = git(repo, "rev-parse", "HEAD");
const normaliseTree = path.join(repo, ".worktrees", "normalise");
const editedTree = path.join(repo, ".worktrees", "edited");
const rosterHead = path.join(repo, ".worktrees", "roster-head");
const refusedTree = path.join(repo, ".worktrees", "lean-7");
for (const tree of [normaliseTree, editedTree, rosterHead])
  git(repo, "worktree", "add", "-q", "--detach", tree, driverHead);
git(repo, "worktree", "add", "-q", "-b", "lean/issue-7", refusedTree, driverHead);
rmSync(path.join(normaliseTree, "tracked.txt"));
await normaliseBuild({
  exec: execp,
  wt: normaliseTree,
  repoRoot: repo,
  branch: "",
  headBefore: driverHead,
  frozen: {},
  attempt: 1,
  issue: 7,
});
await runEditedBaseVersions({
  exec: execp,
  repoRoot: repo,
  wt: editedTree,
  baseSha: driverBase,
  template: "true {file}",
  timeoutMs: 1000,
  edited: ["gone.txt"],
});
await probeTierAtBase({ exec: execp, repoRoot: repo, baseSha: driverHead, issue: 7, cmd: "true", timeoutMs: 1000 });
await withShellTier("true {report}", normaliseTree, async () => "ok");
await runProjectSuite(execp, {
  cwd: normaliseTree,
  bin: "true",
  args: [],
  report: ".lean-roster-report.xml",
  reportCwd: normaliseTree,
  timeoutMs: 1000,
});
await buildProjectRoster({
  exec: execp,
  repoRoot: repo,
  wt: rosterHead,
  baseSha: driverBase,
  issue: 7,
  timeoutMs: 5000,
  config: { roster: "node report-runner.js {report}", testDir: "tests", testGlob: "*.test.ts" },
  rerun: { head: { ran: true, passed: [], failed: ["a.test.ts::test"], exitCode: 1 } },
});
const refusedRun = createRun({ issue: 7, version: "test", models: {}, baseSha: driverHead, branch: "lean/issue-7" });
refusedRun.state = "not-ready";
refusedRun.result = { code: 40, reason: "refused" };
refusedRun.steps = [{ key: "7:decline:0", state: "decline", startedAt: 0, outcome: { kind: "fail" } }];
await startsFresh(repo, refusedRun, async () => "changed ticket");
const checksTree = path.join(repo, ".worktrees", "checks");
await layChecks(depsWith({}), repo, checksTree, driverHead, new Map([["check.txt", Buffer.from("check")]]));
trustSetup(normaliseTree, repo);
mkdirSync(path.join(normaliseTree, "collision"));
let captureRefused = false;
try {
  writeCaptured(normaliseTree, new Map([["collision", Buffer.from("x")]]));
} catch {
  captureRefused = true;
}
assert(captureRefused, "the capture rename failure reaches its cleanup path");

const extendedRecords = readRecords();
for (const [command, target] of [
  ["lean/build-normalise.ts", path.join(normaliseTree, "tracked.txt")],
  ["lean/verify-roster-edited.ts", path.join(editedTree, "gone.txt")],
  ["lean/verify-baseline.ts", path.join(repo, ".worktrees", "lean-7-baseline-base")],
  ["lean/verify-roster-command.ts", path.join(normaliseTree, ".lean-roster-report.xml")],
  ["lean/verify-roster.ts", path.join(repo, ".worktrees", "lean-7-roster-base")],
  ["lean-refused-tree.ts", refusedTree],
  ["lean-direct-proof-review-tree.ts", path.join(checksTree, "check.txt")],
  ["merge-check/deps.ts", path.join(normaliseTree, ".pi")],
] as const) {
  assert(
    extendedRecords.some(
      (record) =>
        record.command === command && record.target === target && record.role === "driver" &&
        record.verdict === "allowed",
    ),
    `driver deletion from ${command} is recorded`,
  );
}
assert(
  extendedRecords.some(
    (record) =>
      record.command === "lean/specify-reset.ts" &&
      typeof record.target === "string" &&
      record.target.startsWith(path.join(normaliseTree, ".lean-capture-")),
  ),
  "the capture temporary-file cleanup is recorded",
);
assert(
  extendedRecords.filter(
    (record) =>
      record.command === "lean/verify-roster-command.ts" &&
      record.target === path.join(normaliseTree, ".lean-roster-report.xml"),
  ).length >= 4,
  "both roster report cleanup entry points are recorded",
);

rmSync(base, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);

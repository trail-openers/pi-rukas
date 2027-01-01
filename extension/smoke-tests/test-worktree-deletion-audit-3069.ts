#!/usr/bin/env bun
/** Issue #3069: shared worktrees are protected and their deletions are attributable. */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { lay } from "../src/lean-direct-attempts-tree.ts";
import { closeScratch, openScratch, sweepScratch } from "../src/lean-direct-proof-review-tree.ts";
import { withShellTier } from "../src/lean/verify-roster-command.ts";
import { writeCaptured } from "../src/lean/specify-reset.ts";
import {
  INITIAL_COUNTERS,
  type LeanRun,
  leanStateFile,
  saveRun,
} from "../src/lean/state.ts";
import { removeReviewerTree } from "../src/reviewer-tree.ts";
import { worktreeRemove } from "../src/worktree.ts";
import { registerDeletionGuard } from "../src/write-fence-deletion.ts";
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

const base = mkdtempSync(path.join(os.tmpdir(), "pi-rukas-3069-"));
const repo = path.join(base, "repo");
mkdirSync(repo);
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

git(repo, "init", "-q", "-b", "main");
git(repo, "config", "user.name", "test");
git(repo, "config", "user.email", "test@example.com");
writeFileSync(path.join(repo, "tracked.txt"), "tracked\n");
git(repo, "add", "tracked.txt");
git(repo, "commit", "-q", "-m", "base");
const own = path.join(repo, ".worktrees", "own");
const other = path.join(repo, ".worktrees", "other");
const outside = path.join(base, "hand-tree");
for (const tree of [own, other, outside])
  git(repo, "worktree", "add", "-q", "--detach", tree, "HEAD");
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
mkdirSync(path.join(own, "scratch"), { recursive: true });
mkdirSync(scratch);
mkdirSync(childTmp);
writeFileSync(path.join(other, "secret.txt"), "never write this into the audit log\n");

const ownEnv = {
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_WRITE_ROOT: own,
  PI_ENSEMBLE_WRITE_REPO: repo,
  PI_ENSEMBLE_WRITE_SCRATCH: scratch,
  PI_ENSEMBLE_CHILD_TMP: childTmp,
  HOME: base,
  TMPDIR: base,
};
const opsEnv = { PI_ENSEMBLE_ROLE: "ops", HOME: base, TMPDIR: base };
const opsRoots = { cwd: repo, labels: [repo], allowed: [repo], repoRoot: repo };
const ops = fakePi();
registerDeletionGuard(ops, { env: opsEnv, cwd: repo, roots: opsRoots });
const developer = fakePi();
registerDeletionGuard(developer, { env: ownEnv, cwd: own });
const outsideDeveloper = fakePi();
registerDeletionGuard(outsideDeveloper, {
  env: { ...ownEnv, PI_ENSEMBLE_WRITE_ROOT: outside },
  cwd: outside,
});
const parentDeveloper = fakePi();
registerDeletionGuard(parentDeveloper, {
  env: { ...ownEnv, PI_ENSEMBLE_WRITE_ROOT: base },
  cwd: base,
});
writeFileSync(path.join(outside, "secret.txt"), "foreign\n");
const unscopedForeign = fakePi();
registerDeletionGuard(unscopedForeign, {
  env: ownEnv,
  cwd: base,
  roots: { cwd: base, labels: [base], allowed: [base], repoRoot: null },
});

const rootResult = await toolCall(ops, `rm -rf ${repo}/.worktrees`);
const otherResult = await toolCall(ops, `rm -rf ${other}`);
const ownResult = await toolCall(developer, `rm -rf ${own}/scratch`);
const ownGitResult = await toolCall(developer, `git -C ${repo} worktree remove --force ${own}`);
const outsideResult = await toolCall(outsideDeveloper, `rm -rf ${outside}`);
const outsideOpsResult = await toolCall(ops, `rm -rf ${outside}`);
const parentOutsideResult = await toolCall(parentDeveloper, `rm -rf ${outside}`);
const foreignDescendantResult = await toolCall(unscopedForeign, `rm -f ${outside}/secret.txt`);
const ownCleanResult = await toolCall(developer, `GIT_WORK_TREE=${own} git clean -fdx`);
const foreignCleanResult = await toolCall(developer, `GIT_WORK_TREE=${outside} git clean -fdx`);
const nodeModules = path.join(repo, "node_modules");
mkdirSync(nodeModules);
const nodeModulesResult = await toolCall(ops, `rm -rf ${nodeModules}`);
const wedged = fakePi();
registerDeletionGuard(wedged, {
  env: opsEnv,
  cwd: repo,
  roots: opsRoots,
  execFn: async () => {
    throw new Error("git is wedged");
  },
});
const wedgedResult = await toolCall(wedged, `rm -rf ${other}`);
const plainRepo = path.join(base, "plain-repo");
mkdirSync(path.join(plainRepo, ".worktrees"), { recursive: true });
const plain = fakePi();
registerDeletionGuard(plain, {
  env: opsEnv,
  cwd: plainRepo,
  roots: { cwd: plainRepo, labels: [plainRepo], allowed: [plainRepo], repoRoot: plainRepo },
  repoRoot: plainRepo,
  execFn: async () => {
    throw new Error("no git repository");
  },
});
const plainResult = await toolCall(plain, `rm -rf ${plainRepo}/.worktrees`);
const inheritedEnv = fakePi();
registerDeletionGuard(inheritedEnv, {
  env: { ...ownEnv, GIT_DIR: `${repo}/.git` },
  cwd: own,
});
const inheritedEnvResult = await toolCall(inheritedEnv, `git worktree remove --force ${outside}`);

const targetlessCommand = `cd ${other} && find -exec rm {} +`;
const protectedCommands = [
  targetlessCommand,
  `rmdir ${other}`,
  `unlink ${other}/secret.txt`,
  `shred ${other}/secret.txt`,
  `find ${other} -delete`,
  `find ${repo}/.worktrees -maxdepth 1 -print0 | xargs -0 -r rm -rf`,
  `node -e 'require("fs").rmSync("${other}", {recursive: true})'`,
  `git -C ${repo} worktree remove --force ${other}`,
  `git --git-dir=${repo}/.git --work-tree=${repo} worktree remove --force .worktrees/other`,
  `GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo} git worktree remove --force .worktrees/other`,
  `export GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; git worktree remove --force .worktrees/other`,
  `GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; git worktree remove --force .worktrees/other`,
  `printf '${other}\\n' | xargs git worktree remove --force`,
  `env -S 'git worktree remove --force ${other}'`,
  `find ${own} -exec env -C ${other} rm -rf secret.txt \\;`,
  `find ${own} -exec env -C ${other} git clean -fdx \\;`,
  `env -S 'g''it worktree remove --force ${other}'`,
  `bash -c 'rm -rf ${other}'`,
  `sh -c 'git -C ${repo} worktree remove --force ${other}'`,
  `eval 'rm -rf ${other}'`,
  `bash -c \"$BODY\"`,
  `eval \"$BODY\"`,
  `find ${own} -exec bash -c 'rm -rf ${other}' \\;`,
  `find ${own} -exec node -e 'require(\"fs\").rmSync(\"${other}\", {recursive:true})' \\;`,
];
const protectedResults = [];
for (const command of protectedCommands) protectedResults.push(await toolCall(ops, command));
const developerBypassCommands = [
  `git -C ${repo} worktree remove --force ${outside}`,
  `GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo} git worktree remove --force ${outside}`,
  `export GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo}; git worktree remove --force ${outside}`,
  `printf '${outside}\\n' | xargs git worktree remove --force`,
  `find ${own} -exec env -C ${outside} rm -rf secret.txt \\;`,
  `find ${own} -exec git -C ${repo} worktree remove --force ${outside} \\;`,
  `find ${own} -execdir git -C ${repo} worktree remove --force ${outside} \\;`,
  `find ${own} -exec env -C ${outside} git -C ${repo} worktree remove --force ${outside} \\;`,
  `GIT_DIR=${repo}/.git git clean -fdx`,
  `git --git-dir=${repo}/.git clean -fdx`,
  `bash -c 'rm -rf ${outside}'`,
  `eval 'git -C ${repo} worktree remove --force ${outside}'`,
  `GIT_WORK_TREE=${other} bash -c 'git clean -fdx'`,
  `GIT_DIR=${repo}/.git bash -c 'git clean -fdx'`,
  `sudo GIT_WORK_TREE=${other} bash -c 'git clean -fdx'`,
  `find ${own} -exec bash -c 'rm -rf ${outside}' \\;`,
  `find ${own} -exec node -e 'require(\"fs\").rmSync(\"${outside}\", {recursive:true})' \\;`,
  `find ${own} -exec sudo GIT_WORK_TREE=${other} git clean -fdx \\;`,
  `command export GIT_WORK_TREE=${other}; bash -c 'git clean -fdx'`,
];
const developerBypassResults = [];
for (const command of developerBypassCommands)
  developerBypassResults.push(await toolCall(developer, command));
const ownFindGitResult = await toolCall(
  developer,
  `find ${own} -exec git -C ${repo} worktree remove --force ${own} \\;`,
);
const ownShellResult = await toolCall(developer, `bash -c 'rm -rf ${own}/scratch'`);
const ownFindReadResult = await toolCall(
  developer,
  `find ${own} -exec node -e 'console.log("ok")' \\;`,
);

if (ownResult === undefined) execFileSync("rm", ["-rf", path.join(own, "scratch")]);
assert(rootResult?.block === true, "the .worktrees root is refused");
assert(otherResult?.block === true, "another lane's registered worktree is refused");
assert(
  !rootResult?.reason.includes(`${repo}/.worktrees`) && !otherResult?.reason.includes(other),
  "child-facing refusals do not disclose the target",
);
assert(ownResult === undefined, "the owning lane may remove inside its own worktree");
assert(ownGitResult === undefined, "the owning lane may remove its own worktree through git");
assert(ownFindGitResult === undefined, "the owning lane may remove its own tree through find -exec git");
assert(ownShellResult === undefined, "the owning lane may remove inside its own tree through bash -c");
assert(ownFindReadResult === undefined, "a read-only interpreter in find -exec stays allowed");
assert(outsideResult === undefined, "an owning lane may remove a worktree outside .worktrees");
assert(outsideOpsResult?.block === true, "an ops child cannot remove a foreign worktree");
assert(
  parentOutsideResult?.block === true,
  "an ancestor of a registered worktree is not ownership of that worktree",
);
assert(
  foreignDescendantResult?.block === true,
  "a foreign worktree is refused through a descendant file without a repo hint",
);
assert(ownCleanResult === undefined, "the owning lane may clean its own git work tree");
assert(
  foreignCleanResult?.block === true,
  "a git work-tree selector cannot redirect a clean into a foreign tree",
);
assert(nodeModulesResult === undefined, "ops can still remove an ordinary checkout directory");
assert(
  wedgedResult?.block === true && wedgedResult.reason.includes("listing"),
  "an unavailable worktree listing fails closed",
);
assert(
  plainResult?.block === true && plainResult.reason.includes("listing"),
  "a .worktrees deletion fails closed without a git marker",
);
assert(
  inheritedEnvResult?.block === true,
  "an inherited git selector cannot redirect a worktree removal",
);
assert(
  protectedResults.every((result) => result?.block === true),
  "removers, interpreters, git selectors, xargs and find directory changes cannot bypass the rule",
);
assert(
  developerBypassResults.every((result) => result?.block === true),
  "the same bypasses are refused without the ops carve-out masking them",
);

const logFile = path.join(repo, ".pi", "work-state", "worktree-deletions.jsonl");
const records = (): Array<Record<string, unknown>> =>
  existsSync(logFile)
    ? readFileSync(logFile, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
const recordFor = (target: string, verdict: string) =>
  records().find((record) => record.target === target && record.verdict === verdict);
for (const [target, verdict, role] of [
  [path.join(repo, ".worktrees"), "refused", "ops"],
  [other, "refused", "ops"],
  [path.join(own, "scratch"), "allowed", "developer"],
] as const) {
  const record = recordFor(target, verdict);
  assert(record !== undefined, `${verdict} deletion of ${path.basename(target)} is recorded`);
  assert(
    record?.role === role &&
      typeof record.command === "string" &&
      typeof record.timestamp === "string" &&
      !Number.isNaN(Date.parse(record.timestamp as string)),
    "the record carries time, role and command",
  );
}
assert(
  records().some(
    (record) =>
      record.command === targetlessCommand &&
      record.target === other &&
      record.verdict === "refused",
  ),
  "a target-less deletion inside a foreign worktree is attributed to its cwd",
);
assert(
  !readFileSync(logFile, "utf8").includes("never write this into the audit log"),
  "the audit never contains deleted file contents",
);

const driverTree = path.join(repo, ".worktrees", "driver-scratch");
mkdirSync(driverTree, { recursive: true });
mkdirSync(`${driverTree}.main`);
closeScratch(driverTree);
await worktreeRemove(async () => ({ stdout: "" }), repo, "generic", true);
const reviewerTree = path.join(repo, ".worktrees", "reviewer-scratch");
mkdirSync(reviewerTree, { recursive: true });
await removeReviewerTree(async () => ({ stdout: "" }), repo, reviewerTree, path.join(repo, ".git"));
const attemptTree = path.join(repo, ".worktrees", "attempt");
mkdirSync(attemptTree);
git(attemptTree, "init", "-q", "-b", "main");
lay(new Map([["file", null]]), attemptTree, ["file"]);
const rosterTree = path.join(repo, ".worktrees", "roster");
mkdirSync(rosterTree, { recursive: true });
const rosterReport = path.join(rosterTree, ".lean-roster-report.xml");
writeFileSync(rosterReport, "stale");
await withShellTier("{report}", rosterTree, async () => "done");
const specifyTree = path.join(repo, ".worktrees", "specify");
mkdirSync(specifyTree, { recursive: true });
mkdirSync(path.join(specifyTree, "destination"));
let specifyFailed = false;
try {
  writeCaptured(specifyTree, new Map([["destination", Buffer.from("x")]]));
} catch {
  specifyFailed = true;
}
assert(specifyFailed, "the capture cleanup fixture reaches its rename failure");
const stateFile = leanStateFile(attemptTree, 7);
mkdirSync(stateFile, { recursive: true });
const run: LeanRun = {
  schema: 1,
  issue: 7,
  version: "test",
  models: {},
  baseSha: "0".repeat(40),
  branch: "main",
  state: "ready",
  counters: INITIAL_COUNTERS,
  steps: [],
};
let stateFailed = false;
try {
  saveRun(attemptTree, run);
} catch {
  stateFailed = true;
}
assert(stateFailed, "the state cleanup fixture reaches its rename failure");
for (const [command, target] of [
  ["lean-direct-proof-review-tree.ts", driverTree],
  ["lean-direct-proof-review-tree.ts", `${driverTree}.main`],
  ["worktree.ts", path.join(repo, ".worktrees", "generic")],
  ["reviewer-tree.ts", reviewerTree],
  ["lean-direct-attempts-tree.ts", path.join(attemptTree, "file")],
  ["lean/verify-roster-command.ts", rosterReport],
] as const) {
  assert(
    records().some(
      (record) =>
        record.command === command &&
        record.target === target &&
        record.role === "driver" &&
        record.verdict === "allowed",
    ),
    `driver deletion from ${command} is recorded`,
  );
}
assert(
  records().some(
    (record) =>
      record.command === "lean/specify-reset.ts" &&
      String(record.target).includes(".lean-capture-"),
  ),
  "capture temp-file cleanup is attributed",
);
assert(
  records().some(
    (record) =>
      record.command === "lean/state-store.ts" &&
      String(record.target).startsWith(path.dirname(stateFile)),
  ),
  "state temp-file cleanup is attributed",
);

const blockedRepo = path.join(base, "audit-blocked");
const blockedOwn = path.join(blockedRepo, ".worktrees", "own");
mkdirSync(path.join(blockedRepo, ".git"), { recursive: true });
mkdirSync(blockedOwn, { recursive: true });
writeFileSync(path.join(blockedRepo, ".pi"), "not a directory");
const blocked = fakePi();
registerDeletionGuard(blocked, {
  env: ownEnv,
  cwd: blockedOwn,
  roots: {
    cwd: blockedOwn,
    labels: [blockedOwn],
    allowed: [blockedOwn],
    repoRoot: blockedRepo,
  },
  repoRoot: blockedRepo,
  execFn: async () => ({
    stdout: `worktree ${blockedRepo}\nworktree ${blockedOwn}\n`,
  }),
});
const blockedResult = await toolCall(blocked, `rm -rf ${blockedOwn}`);
let driverAuditRefused = false;
try {
  closeScratch(blockedOwn);
} catch {
  driverAuditRefused = true;
}
assert(
  blockedResult?.block === true && blockedResult.reason.includes("attribution"),
  "an attribution failure refuses the child deletion",
);
assert(
  driverAuditRefused && existsSync(blockedOwn),
  "an attribution failure aborts a driver deletion before it removes anything",
);

const openTree = path.join(repo, ".worktrees", "open-scratch");
mkdirSync(openTree, { recursive: true });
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
const sweepTree = path.join(repo, ".worktrees", "lean-7-proof-100");
mkdirSync(sweepTree, { recursive: true });
mkdirSync(`${sweepTree}.main`);
await sweepScratch(depsWith({ exec: async () => ({ stdout: "" }) }), repo, 7, 200);
for (const target of [openTree, `${openTree}.main`, sweepTree, `${sweepTree}.main`]) {
  assert(
    records().some(
      (record) =>
        record.command === "lean-direct-proof-review-tree.ts" &&
        record.target === target &&
        record.role === "driver" &&
        record.verdict === "allowed",
    ),
    `driver scratch deletion of ${path.basename(target)} is recorded`,
  );
}

rmSync(base, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);

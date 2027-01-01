#!/usr/bin/env bun
/** Issue #3069: shared worktree deletion is refused and attributable. */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { lay } from "../src/lean-direct-attempts-tree.ts";
import {
  closeScratch,
  openScratch,
  sweepScratch,
} from "../src/lean-direct-proof-review-tree.ts";
import { withShellTier } from "../src/lean/verify-roster-command.ts";
import { trustSetup } from "../src/merge-check/deps.ts";
import { openPlanBase } from "../src/plan-base-tree.ts";
import { removeReviewerTree } from "../src/reviewer-tree.ts";
import { recordDriverWorktreeCleanup } from "../src/worktree-deletion-audit.ts";
import { worktreeRemove } from "../src/worktree.ts";
import {
  deletionRootsFrom,
  firstDeletionOutside,
  registerDeletionGuard,
} from "../src/write-fence-deletion.ts";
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
try {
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
  const outside = path.join(base, "hand-tree");
  for (const tree of [own, other, outside])
    git(repo, "worktree", "add", "-q", "--detach", tree, "HEAD");
  const scratch = path.join(base, "scratch");
  const childTmp = path.join(base, "child-tmp");
  mkdirSync(path.join(own, "scratch"), { recursive: true });
  mkdirSync(scratch);
  mkdirSync(childTmp);
  writeFileSync(path.join(other, "secret.txt"), "never write this into the audit log\n");

  const ops = fakePi();
  registerDeletionGuard(ops, {
    env: { PI_ENSEMBLE_ROLE: "ops", HOME: base, TMPDIR: base },
    cwd: repo,
    roots: { cwd: repo, labels: [repo], allowed: [repo], repoRoot: repo },
  });
  const developer = fakePi();
  registerDeletionGuard(developer, {
    env: {
      PI_ENSEMBLE_ROLE: "developer",
      PI_ENSEMBLE_WRITE_ROOT: own,
      PI_ENSEMBLE_WRITE_REPO: repo,
      PI_ENSEMBLE_WRITE_SCRATCH: scratch,
      PI_ENSEMBLE_CHILD_TMP: childTmp,
      HOME: base,
      TMPDIR: base,
    },
    cwd: own,
  });
  const syncRoots = deletionRootsFrom(
    {
      PI_ENSEMBLE_ROLE: "developer",
      PI_ENSEMBLE_WRITE_ROOT: own,
      PI_ENSEMBLE_WRITE_REPO: repo,
      PI_ENSEMBLE_WRITE_SCRATCH: scratch,
      PI_ENSEMBLE_CHILD_TMP: childTmp,
      HOME: base,
      TMPDIR: base,
    },
    own,
  );
  assert(
    firstDeletionOutside(`rm -rf ${other}`, syncRoots) !== undefined,
    "the synchronous API also refuses a foreign worktree",
  );
  assert(
    firstDeletionOutside(`rm -rf ${own}/scratch`, syncRoots) === undefined,
    "the synchronous API preserves the owning lane's cleanup",
  );

  const outsideDeveloper = fakePi();
  registerDeletionGuard(outsideDeveloper, {
    env: {
      PI_ENSEMBLE_ROLE: "developer",
      PI_ENSEMBLE_WRITE_ROOT: outside,
      PI_ENSEMBLE_WRITE_REPO: repo,
      HOME: base,
      TMPDIR: base,
    },
    cwd: outside,
  });

  const rootResult = await toolCall(ops, `rm -rf ${repo}/.worktrees`);
  const otherResult = await toolCall(ops, `rm -rf ${other}`);
  const ownResult = await toolCall(developer, `rm -rf ${own}/scratch`);
  const foreignResult = await toolCall(developer, `rm -rf ${other}`);
  const outsideResult = await toolCall(outsideDeveloper, `rm -rf ${outside}`);
  const nodeModules = path.join(repo, "node_modules");
  mkdirSync(nodeModules);
  const nodeModulesResult = await toolCall(ops, `rm -rf ${nodeModules}`);
  assert(rootResult?.block === true, "the .worktrees root is refused");
  assert(otherResult?.block === true, "another lane's registered worktree is refused");
  assert(ownResult === undefined, "the owning lane may remove inside its own worktree");
  assert(foreignResult?.block === true, "the owning lane cannot remove a sibling worktree");
  assert(outsideResult === undefined, "a worktree outside .worktrees remains removable by its owner");
  assert(nodeModulesResult === undefined, "ops can still remove an ordinary checkout directory");

  const ownGitResult = await toolCall(
    developer,
    `git -C ${repo} worktree remove --force ${own}`,
  );
  assert(ownGitResult === undefined, "the owning lane may remove its own tree through git");
  const protectedCommands = [
    `rmdir ${other}`,
    `unlink ${other}/secret.txt`,
    `shred ${other}/secret.txt`,
    `find ${other} -delete`,
    `find ${repo}/.worktrees -maxdepth 1 -print0 | xargs -0 -r rm -rf`,
    `node -e 'require("fs").rmSync("${other}", {recursive: true})'`,
    `git -C ${repo} worktree remove --force ${other}`,
    `git --git-dir=${repo}/.git --work-tree=${repo} worktree remove --force .worktrees/other`,
    `GIT_DIR=${repo}/.git GIT_WORK_TREE=${repo} git worktree remove --force .worktrees/other`,
    `printf '${other}\\n' | xargs git worktree remove --force`,
    `env -S 'git worktree remove --force ${other}'`,
    `git --work-tree=$TARGET clean -fdx`,
    `git -C $TARGET worktree remove --force ${other}`,
    `GIT_WORK_TREE=$TARGET git clean -fdx`,
  ];
  for (const command of protectedCommands) {
    const result = await toolCall(ops, command);
    assert(result?.block === true, `protected deletion is refused: ${command}`);
  }
  const foreignClean = await toolCall(developer, `GIT_WORK_TREE=${other} git clean -fdx`);
  assert(foreignClean?.block === true, "a git work-tree selector cannot redirect a clean");
  const relativeSelector = await toolCall(
    developer,
    `GIT_WORK_TREE=.worktrees/other git -C ${repo} clean -fdx`,
  );
  assert(relativeSelector?.block === true, "a relative git selector is judged after -C");
  for (const command of [
    `export GIT_WORK_TREE=${other}; git clean -fdx`,
    `GIT_WORK_TREE=${other} git clean -fdx | cat`,
    `(GIT_WORK_TREE=${other} git clean -fdx)`,
    `env -S 'GIT_WORK_TREE=${other} git clean -fdx'`,
  ]) {
    const result = await toolCall(developer, command);
    assert(result?.block === true, `a git work-tree selector cannot cross shell boundaries: ${command}`);
  }
  const cleanOperand = await toolCall(ops, `git -C ${repo} clean -ffdx .worktrees/other`);
  assert(cleanOperand?.block === true, "git clean path operands are judged after -C");
  const inheritedSelector = fakePi();
  registerDeletionGuard(inheritedSelector, {
    env: { PI_ENSEMBLE_ROLE: "developer", HOME: base, TMPDIR: base, GIT_WORK_TREE: other },
    cwd: own,
    roots: { cwd: own, labels: [own], allowed: [own], repoRoot: repo },
  });
  const inheritedResult = await toolCall(inheritedSelector, "git clean -fdx");
  assert(inheritedResult?.block === true, "an inherited GIT_WORK_TREE cannot redirect a clean");
  const dynamicSelector = fakePi();
  registerDeletionGuard(dynamicSelector, {
    env: { PI_ENSEMBLE_ROLE: "developer", HOME: base, TMPDIR: base },
    cwd: own,
    roots: { cwd: own, labels: [own], allowed: [own], repoRoot: repo },
  });
  const dynamicResult = await toolCall(dynamicSelector, "read GIT_WORK_TREE\ngit clean -fdx");
  assert(dynamicResult?.block === true, "a dynamically assigned GIT_WORK_TREE fails closed");
  const envRedirect = await toolCall(developer, `env -C ${other} rm -rf ../other`);
  assert(envRedirect?.block === true, "env -C cannot redirect a relative deletion");
  const interpreterRedirect = await toolCall(
    developer,
    `cd ${other} && node -e 'require("fs").rmSync("secret.txt"); console.log("${own}/keep")'`,
  );
  assert(interpreterRedirect?.block === true, "an unrelated literal cannot hide a foreign interpreter deletion");
  for (const command of [
    `find ${own} -exec git -C ${repo} worktree remove --force ${other} \\;`,
    `find ${own} -execdir git -C ${repo} worktree remove --force ${other} \\;`,
    `find ${own} ${other} -execdir git clean -fdx \\;`,
    `find ${own} -exec node -e 'require("fs").rmSync("${other}", {recursive:true})' \\;`,
    `find ${own} -exec env -C ${other} rm -rf secret.txt \\;`,
    `find ${own} -execdir env -C ${other} rm -rf secret.txt \\;`,
    `cd ${repo} && find .worktrees/own -exec env -C ${other} rm -rf {} + \\;`,
    `cd ${repo} && find .worktrees/own -print0 | xargs -0 env -C ${other} rm -rf`,
  ]) {
    const result = await toolCall(developer, command);
    assert(result?.block === true, `find -exec cannot hide a foreign deletion: ${command}`);
  }
  const ownFindGit = await toolCall(
    developer,
    `find ${own} -exec git -C ${repo} worktree remove --force ${own} \\;`,
  );
  assert(ownFindGit === undefined, "the owning lane may remove its own tree through find -exec git");
  const ownFindEnv = await toolCall(
    developer,
    `find ${own} -exec env -C ${own} rm -rf scratch \\;`,
  );
  assert(ownFindEnv === undefined, "env -C preserves an owning lane's own cleanup");

  const broad = fakePi();
  registerDeletionGuard(broad, {
    env: { PI_ENSEMBLE_ROLE: "developer", HOME: base, TMPDIR: base },
    cwd: base,
    roots: { cwd: base, labels: [base], allowed: [base], repoRoot: repo },
  });
  const outsideForeign = await toolCall(broad, `rm -rf ${outside}`);
  assert(outsideForeign?.block === true, "a broad root does not own a foreign worktree outside .worktrees");
  const broadAncestor = await toolCall(broad, `rm -rf ${base}`);
  assert(broadAncestor?.block === true, "deleting a broad ancestor is refused");

  const repo2 = path.join(base, "repo2");
  mkdirSync(repo2);
  git(repo2, "init", "-q", "-b", "main");
  git(repo2, "config", "user.name", "test");
  git(repo2, "config", "user.email", "test@example.com");
  writeFileSync(path.join(repo2, "f"), "x");
  git(repo2, "add", "f");
  git(repo2, "commit", "-q", "-m", "base");
  const other2 = path.join(repo2, ".worktrees", "other");
  git(repo2, "worktree", "add", "-q", "--detach", other2, "HEAD");
  const crossRepo = await toolCall(broad, `git -C ${repo2} worktree remove --force ${other2}`);
  assert(crossRepo?.block === true, "a git selector cannot hide another checkout's worktree");

  const nested = path.join(outside, "nested");
  mkdirSync(nested);
  git(nested, "init", "-q", "-b", "main");
  git(nested, "config", "user.name", "test");
  git(nested, "config", "user.email", "test@example.com");
  writeFileSync(path.join(nested, "file"), "nested\n");
  git(nested, "add", "file");
  git(nested, "commit", "-q", "-m", "nested");
  const unscoped = fakePi();
  registerDeletionGuard(unscoped, {
    env: { PI_ENSEMBLE_ROLE: "developer", HOME: base, TMPDIR: base },
    cwd: base,
    roots: { cwd: base, labels: [base], allowed: [base], repoRoot: null },
  });
  const nestedResult = await toolCall(unscoped, `rm -rf ${nested}/file`);
  assert(
    nestedResult?.block === true,
    "a nested checkout cannot mask the outer registered worktree",
  );
  const unresolvedBroad = await toolCall(unscoped, `rm -rf ${base}`);
  assert(
    unresolvedBroad?.block === true && unresolvedBroad.reason.includes("listing"),
    "a broad root with unresolved registered trees fails closed",
  );

  const alias = path.join(repo, ".worktrees", "alias");
  git(repo, "worktree", "add", "-q", "--detach", alias, "HEAD");
  rmSync(alias, { recursive: true, force: true });
  symlinkSync(own, alias, "dir");
  const aliasResult = await toolCall(developer, `rm -rf ${alias}`);
  assert(aliasResult?.block === true, "a registered lexical alias remains foreign");
  const dotdotLink = path.join(own, "dotdot-link");
  symlinkSync(other, dotdotLink, "dir");
  const dotdotResult = await toolCall(developer, `rm -rf ${dotdotLink}/../other`);
  assert(dotdotResult?.block === true, "symlink plus .. is resolved before ownership");
  const cdDotdot = await toolCall(developer, `cd ${dotdotLink}/../other && rm -rf secret.txt`);
  assert(cdDotdot?.block === true, "cd resolves symlink plus .. before a relative deletion");
  const gitDotdot = await toolCall(developer, `git -C ${dotdotLink}/../other clean -fdx`);
  assert(gitDotdot?.block === true, "git -C uses symlink-aware parent resolution");

  const wedged = fakePi();
  registerDeletionGuard(wedged, {
    env: { PI_ENSEMBLE_ROLE: "ops", HOME: base, TMPDIR: base },
    cwd: repo,
    roots: { cwd: repo, labels: [repo], allowed: [repo], repoRoot: repo },
    execFn: async () => {
      throw new Error("git is wedged");
    },
  } as Parameters<typeof registerDeletionGuard>[1]);
  const wedgedResult = await toolCall(wedged, `rm -rf ${other}`);
  assert(
    wedgedResult?.block === true && wedgedResult.reason.includes("listing"),
    "an unavailable registered-worktree listing fails closed",
  );

  const driverTree = path.join(repo, ".worktrees", "driver-scratch");
  mkdirSync(driverTree, { recursive: true });
  mkdirSync(`${driverTree}.main`);
  closeScratch(driverTree);

  const openTree = path.join(repo, ".worktrees", "open-scratch");
  mkdirSync(openTree, { recursive: true });
  await openScratch(
    {
      exec: async () => {
        throw new Error("stop after scratch cleanup");
      },
    },
    repo,
    openTree,
    "HEAD",
  );
  const sweepTree = path.join(repo, ".worktrees", "lean-7-proof-100");
  mkdirSync(sweepTree, { recursive: true });
  mkdirSync(`${sweepTree}.main`);
  await sweepScratch({ exec: async () => ({ stdout: "" }) }, repo, 7, 200);
  const reviewerTree = path.join(repo, ".worktrees", "reviewer-scratch");
  mkdirSync(reviewerTree, { recursive: true });
  await removeReviewerTree(async () => ({ stdout: "" }), repo, reviewerTree, path.join(repo, ".git"));
  const externalReviewer = path.join(base, "external-reviewer");
  mkdirSync(externalReviewer);
  await removeReviewerTree(
    async () => ({ stdout: "" }),
    repo,
    externalReviewer,
    path.join(repo, ".git"),
  );
  await worktreeRemove(async () => ({ stdout: "" }), repo, "generic", true);

  const origin = path.join(base, "origin.git");
  const planRepo = path.join(base, "plan-clone");
  git(base, "init", "--bare", "-q", "-b", "main", origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, planRepo);
  git(planRepo, "remote", "set-head", "origin", "main");
  process.env.PI_ENSEMBLE_PLAN_CACHE = "1";
  const planBase = await openPlanBase(planRepo);
  await planBase.release();
  const planLog = path.join(planRepo, ".pi", "work-state", "worktree-deletions.jsonl");
  const planRecords = existsSync(planLog)
    ? readFileSync(planLog, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
  assert(
    planRecords.some(
      (record) =>
        record.command === "plan-base-tree.ts" &&
        record.target === planBase.readRoot &&
        record.role === "driver" &&
        record.verdict === "allowed",
    ),
    "plan base teardown is attributed even outside .worktrees",
  );

  const attemptTree = path.join(repo, ".worktrees", "attempt");
  mkdirSync(attemptTree);
  lay(new Map([["file", null]]), attemptTree, ["file"]);
  const rosterTree = path.join(repo, ".worktrees", "roster");
  mkdirSync(rosterTree);
  await withShellTier("{report}", rosterTree, async () => "done");
  const setupSource = path.join(repo, ".worktrees", "setup-source");
  mkdirSync(path.join(setupSource, ".pi"), { recursive: true });
  trustSetup(setupSource, repo);
  const cleanupTree = path.join(repo, ".worktrees", "cleanup");
  mkdirSync(cleanupTree);
  recordDriverWorktreeCleanup({ command: "cleanup-test.ts", target: cleanupTree });
  rmSync(cleanupTree, { recursive: true, force: true });
  const ordinaryFile = path.join(repo, "ordinary.tmp");
  writeFileSync(ordinaryFile, "ordinary");
  recordDriverWorktreeCleanup({ command: "cleanup-test.ts", target: ordinaryFile });
  rmSync(ordinaryFile, { force: true });

  const logFile = path.join(repo, ".pi", "work-state", "worktree-deletions.jsonl");
  const records = (): Array<Record<string, unknown>> =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];
  for (const [target, verdict, role] of [
    [path.join(repo, ".worktrees"), "refused", "ops"],
    [other, "refused", "ops"],
    [path.join(own, "scratch"), "allowed", "developer"],
    [driverTree, "allowed", "driver"],
    [`${driverTree}.main`, "allowed", "driver"],
    [openTree, "allowed", "driver"],
    [`${openTree}.main`, "allowed", "driver"],
    [sweepTree, "allowed", "driver"],
    [`${sweepTree}.main`, "allowed", "driver"],
    [reviewerTree, "allowed", "driver"],
    [path.join(repo, ".worktrees", "generic"), "allowed", "driver"],
    [path.join(attemptTree, "file"), "allowed", "driver"],
    [path.join(rosterTree, ".lean-roster-report.xml"), "allowed", "driver"],
    [path.join(setupSource, ".pi"), "allowed", "driver"],
    [cleanupTree, "allowed", "driver"],
  ] as const) {
    const record = records().find((entry) => entry.target === target && entry.verdict === verdict);
    assert(record !== undefined, `${verdict} deletion of ${path.basename(target)} is recorded`);
    assert(
      record?.role === role &&
        typeof record.command === "string" &&
        typeof record.timestamp === "string" &&
        !Number.isNaN(Date.parse(record.timestamp as string)),
      "the record carries time, role and command",
    );
  }
  for (const command of [
    "lean-direct-proof-review-tree.ts",
    "reviewer-tree.ts",
    "worktree.ts",
    "lean-direct-attempts-tree.ts",
    "lean/verify-roster-command.ts",
    "merge-check/deps.ts",
  ]) {
    assert(
      records().some((record) => record.command === command && record.role === "driver"),
      `driver attribution names ${command}`,
    );
  }
  assert(
    records().some(
      (record) =>
        record.target === `${dotdotLink}/../other` && record.verdict === "refused",
    ),
    "the attribution preserves the attempted symlink/.. target",
  );
  assert(
    !records().some((record) => record.target === ordinaryFile),
    "ordinary checkout cleanup does not create worktree audit rows",
  );
  assert(
    !records().some((record) => record.target === externalReviewer),
    "external reviewer cleanup does not dirty the reviewed checkout",
  );
  assert(
    !readFileSync(logFile, "utf8").includes("never write this into the audit log"),
    "the audit never contains deleted file contents",
  );

  const blockedRepo = path.join(base, "audit-blocked");
  const blockedOwn = path.join(blockedRepo, ".worktrees", "own");
  mkdirSync(path.join(blockedRepo, ".git"), { recursive: true });
  mkdirSync(blockedOwn, { recursive: true });
  writeFileSync(path.join(blockedRepo, ".pi"), "not a directory");
  const blocked = fakePi();
  registerDeletionGuard(blocked, {
    env: { PI_ENSEMBLE_ROLE: "developer", HOME: base, TMPDIR: base },
    cwd: blockedOwn,
    roots: {
      cwd: blockedOwn,
      labels: [blockedOwn],
      allowed: [blockedOwn],
      repoRoot: blockedRepo,
    },
    execFn: async () => ({
      stdout: `worktree ${blockedRepo}\\nworktree ${blockedOwn}\\n`,
    }),
  } as Parameters<typeof registerDeletionGuard>[1]);
  const blockedResult = await toolCall(blocked, `rm -rf ${blockedOwn}`);
  assert(
    blockedResult?.block === true && blockedResult.reason.includes("attribution"),
    "an attribution failure refuses the child deletion",
  );
  let driverAuditRefused = false;
  try {
    closeScratch(blockedOwn);
  } catch {
    driverAuditRefused = true;
  }
  assert(
    driverAuditRefused && existsSync(blockedOwn),
    "an attribution failure aborts a driver deletion before it removes anything",
  );
  let reviewerAuditRefused = false;
  try {
    await removeReviewerTree(async () => ({ stdout: "" }), blockedRepo, blockedOwn, path.join(blockedRepo, ".git"));
  } catch {
    reviewerAuditRefused = true;
  }
  assert(!reviewerAuditRefused && existsSync(blockedOwn), "reviewer teardown stays best-effort on attribution failure");
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

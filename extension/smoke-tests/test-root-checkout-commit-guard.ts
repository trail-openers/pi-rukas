#!/usr/bin/env bun
/** Regression rows for commits and branch writes aimed at the protected main checkout. */

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import {
  buildGitConfigFixture,
  removeGitConfigFixture,
} from "./lib/git-config-guard-fixture.ts";
import { contextOf } from "./lib/git-config-guard-mutant.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { gitAsk, rootCheckoutCommitRefusal } from "../src/git-root-commit-guard.ts";

const fx = buildGitConfigFixture();
const context = contextOf(fx.main);
const linkedGitDir = path.resolve(
  fx.worktree,
  execFileSync("git", ["rev-parse", "--git-dir"], {
    cwd: fx.worktree,
    encoding: "utf8",
    env: gitTestEnv(),
  }).trim(),
);
execFileSync("git", ["branch", "fooBbar"], { cwd: fx.main, env: gitTestEnv() });
execFileSync("git", ["branch", "plainTopic"], { cwd: fx.main, env: gitTestEnv() });
writeFileSync(path.join(fx.main, "tracked.txt"), "base\n");
execFileSync("git", ["add", "tracked.txt"], { cwd: fx.main, env: gitTestEnv() });
execFileSync("git", ["commit", "-m", "track a file"], { cwd: fx.main, env: gitTestEnv() });
execFileSync("git", ["config", "alias.co", "commit"], { cwd: fx.main, env: gitTestEnv() });
execFileSync("git", ["config", "alias.merge", "commit"], { cwd: fx.main, env: gitTestEnv() });
execFileSync("git", ["config", "alias.status", "commit"], { cwd: fx.main, env: gitTestEnv() });

async function verdict(command: string, cwd: string): Promise<string> {
  const decision = await rootCheckoutCommitRefusal(
    command,
    cwd,
    gitAsk,
    process.env,
    context,
  );
  if (decision.faulted === true) return "faulted";
  return decision.refused === undefined ? "allowed" : "refused";
}

async function row(command: string, cwd: string, expected: string, label: string): Promise<void> {
  const actual = await verdict(command, cwd);
  assert(actual === expected, `${label}: ${command} from ${cwd} (got ${actual}, want ${expected})`);
}

await row("git add -A", fx.main, "refused", "add at main");
await row("git stage -A", fx.main, "refused", "stage is add at main");
await row("git stage -A", fx.worktree, "allowed", "stage in linked worktree");
await row("git stage -A", fx.outside, "allowed", "stage in scratch repository");
await row("bash -c 'git add -A'", fx.main, "refused", "readable shell body");
await row("bash setup.sh", fx.main, "allowed", "script file residual");
await row("python3 setup.py", fx.main, "allowed", "interpreter script residual");
await row("oo git add -A", fx.main, "refused", "wrapped add at main");
await row("git commit -m base", fx.main, "refused", "commit at main");
await row("git commit --amend -m base", fx.main, "refused", "amend at main");
await row("git commit --dry-run -m base", fx.main, "allowed", "dry-run commit");
await row("git commit -m --dry-run", fx.main, "refused", "commit message that looks like dry-run");
await row("git commit -m -h", fx.main, "refused", "commit message that looks like help");
await row("git commit -m --status", fx.main, "refused", "commit message that looks like status");
await row("git commit --status -m base", fx.main, "refused", "status does not make a commit read-only");
await row(`git -C ${fx.main} add -A`, fx.outside, "refused", "add through -C");
await row(`env -C ${fx.main} git add -A`, fx.outside, "refused", "add through env -C into main");
await row(`env -C${fx.main} git add -A`, fx.outside, "refused", "add through glued env -C into main");
await row(`env --chdir=${fx.main} git add -A`, fx.outside, "refused", "add through env --chdir into main");
await row(`env -C ${fx.main} bash -c 'git add -A'`, fx.outside, "refused", "add through env -C and bash body into main");
await row(`env -C ${fx.worktree} bash -c 'git add -A'`, fx.main, "allowed", "add through env -C and bash body into linked worktree");
await row(`env -C ${fx.worktree} git add -A`, fx.main, "allowed", "add through env -C into linked worktree");
await row(`env -C ${fx.outside} git add -A`, fx.main, "allowed", "add through env -C into scratch repository");
await row(`git -c user.name=x -C ${fx.main} add -A`, fx.outside, "refused", "add through -C after -c");
await row(`git --no-pager -C ${fx.main} add -A`, fx.outside, "refused", "add through -C after a valueless global");
await row(`git --git-dir=${fx.gitDir} add -A`, fx.outside, "refused", "add through --git-dir");
await row(`git --git-dir=${linkedGitDir} add -A`, fx.main, "allowed", "named linked git-dir");
await row(`GIT_DIR=${fx.gitDir} git commit -m base`, fx.outside, "refused", "commit through GIT_DIR");
await row(`GIT_DIR=${fx.outsideGitDir} GIT_WORK_TREE=${fx.main} GIT_INDEX_FILE=${path.join(fx.gitDir, "index")} git add -A`, fx.outside, "refused", "index override into the main index");
await row(`cd ${fx.outside} && git -C ${fx.main} commit -m base`, fx.worktree, "refused", "cd chain");
await row(`cd ${fx.main} && git add -A`, fx.outside, "refused", "cd into main");
await row(`cd ${fx.main}; if false; then cd ${fx.outside}; fi; git add -A`, fx.outside, "refused", "skipped conditional cd stays fail-closed");
await row(`export GIT_DIR=${fx.gitDir}; git add -A`, fx.outside, "refused", "exported GIT_DIR reaches the next add");
await row(`export GIT_DIR=${fx.outsideGitDir}; git add -A`, fx.main, "allowed", "exported GIT_DIR can name scratch");
await row(`export GIT_DIR=${fx.gitDir}; unset GIT_DIR; git add -A`, fx.outside, "allowed", "unset clears exported GIT_DIR");
await row(`eval 'export GIT_DIR=${fx.gitDir}'; git add -A`, fx.outside, "refused", "eval export reaches the next add");
await row(`eval 'cd ${fx.main}'; git add -A`, fx.outside, "refused", "eval cd reaches the next add");
await row(`eval 'echo hi'; git add -A`, fx.outside, "allowed", "unrelated eval leaves the target unchanged");
await row(`export GIT_DIR=${fx.outsideGitDir}; export $NAME=${fx.gitDir}; git add -A`, fx.outside, "refused", "dynamic export fails closed");
await row(`f() { git add -A; }; cd ${fx.main}; f`, fx.outside, "refused", "function call uses its call-site cwd");
await row(`f() { git add -A; }; cd ${fx.worktree}; f`, fx.main, "allowed", "function call in a linked worktree");
await row(`f() { git add -A; }; cd ${fx.outside}; f`, fx.main, "allowed", "function call in a scratch repository");
await row(`function f { git add -A; }; cd ${fx.main}; f`, fx.outside, "refused", "function keyword uses its call-site cwd");
await row(`function f() { git add -A; }; cd ${fx.main}; f`, fx.outside, "refused", "function keyword with parentheses uses its call-site cwd");
await row(`f() { cd ${fx.main}; }; f; git add -A`, fx.outside, "refused", "function cd persists at its call site");
await row(`f() { export GIT_DIR=${fx.gitDir}; false; }; f || git add -A`, fx.outside, "refused", "function export remains visible on an or branch");
await row(`cd ${fx.worktree} && git add -A`, fx.main, "allowed", "cd into linked worktree");
await row(`cd ${fx.outside} && git add -A`, fx.main, "allowed", "cd out of main");
await row(`(cd ${fx.main} && git add -A)`, fx.outside, "refused", "subshell cd into main");
await row(`(cd ${fx.outside} && git add -A)`, fx.main, "allowed", "subshell cd out of main");
await row(`cd ${fx.main} || git add -A`, fx.outside, "refused", "uncertain cd chain");
await row(`git -C ${fx.worktree} add -A`, fx.main, "allowed", "linked worktree through -C");
await row("git add -A", fx.worktree, "allowed", "add in linked worktree");
await row("oo git add -A", fx.worktree, "allowed", "wrapped add in linked worktree");
await row("git commit -m base", fx.worktree, "allowed", "commit in linked worktree");
await row("git add -A", fx.outside, "allowed", "add outside");
await row("git commit -m base", fx.outside, "allowed", "commit outside");
await row("git add -A", fx.nonrepo, "refused", "unresolved repository");
await row("git -C $TARGET add -A", fx.main, "refused", "dynamic target");
await row(`echo "$(git add -A)" && cd ${fx.outside}`, fx.main, "refused", "substitution uses its own cwd before a later cd");
await row(`echo \`git add -A\` && cd ${fx.outside}`, fx.main, "refused", "backtick substitution uses its own cwd before a later cd");
await row(`git checkout main && echo "$(git checkout -b topic)" && git update-ref refs/heads/topic HEAD^`, fx.main, "refused", "substitution branch switch is ordered before the update-ref");
await row(`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.co GIT_CONFIG_VALUE_0=commit git co -m base`, fx.main, "refused", "environment-defined commit alias");
await row(`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.co GIT_CONFIG_VALUE_0=commit git co -m base`, fx.worktree, "allowed", "environment-defined commit alias in a linked worktree");
await row(`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.co GIT_CONFIG_VALUE_0=commit git co -m base`, fx.outside, "allowed", "environment-defined commit alias in scratch");
await row("git co -m base", fx.main, "refused", "repository-defined commit alias");
await row("git co -m base", fx.worktree, "allowed", "repository-defined commit alias in a linked worktree");
await row("git co -m base", fx.outside, "allowed", "repository-defined commit alias in scratch");

await row("git branch -f main", fx.main, "refused", "force main");
await row("git branch -f $BRANCH", fx.main, "refused", "dynamic branch target");
await row("git branch -fv main", fx.main, "refused", "clustered force main");
await row("git branch -f --sort refname main", fx.main, "refused", "force main behind a valued branch option");
await row("git branch -f --set-upstream-to origin/main main", fx.main, "refused", "force main behind an upstream option");
await row("git branch -f linked", fx.main, "refused", "force linked branch");
await row("git branch -f topic", fx.main, "allowed", "force unprotected branch");
await row("git branch --forc main HEAD", fx.main, "refused", "abbreviated force main");
await row("git checkout -B main", fx.main, "refused", "force-checkout main");
await row("git checkout -B topic -B main", fx.main, "refused", "last repeated force-checkout target");
await row("git switch -C topic -C main", fx.main, "refused", "last repeated force-switch target");
await row("git checkout -B topic -b other && git update-ref refs/heads/other HEAD", fx.main, "refused", "conflicting checkout branch options");
await row("git switch -C topic -c other && git update-ref refs/heads/other HEAD", fx.main, "refused", "conflicting switch branch options");
await row("git checkout --track fooBbar -B main", fx.main, "refused", "force-checkout main after a valued track option");
await row("git checkout --recurse-submodules fooBbar -B main", fx.main, "refused", "force-checkout main after a valued recurse option");
await row("git checkout -B linked", fx.main, "refused", "force-checkout linked");
await row("git checkout -B topic", fx.main, "allowed", "force-checkout new branch");
await row("git switch -C main", fx.main, "refused", "force-switch main");
await row("git switch --force-c main", fx.main, "refused", "abbreviated force-switch main");
await row("git switch -qC main", fx.main, "refused", "clustered force-switch main");
await row("git switch -C linked", fx.main, "refused", "force-switch linked");
await row("git switch -c topic", fx.main, "allowed", "create branch");
await row("git checkout -b topic", fx.main, "allowed", "create branch with checkout");
await row("git checkout main", fx.main, "allowed", "ordinary checkout");
await row("git checkout -b topic && git branch -f topic", fx.main, "refused", "new current branch force");
await row("git checkout -b topic && git branch -f other", fx.main, "allowed", "other branch after create");
await row("git checkout -b other && git checkout tracked.txt && git commit-tree HEAD^{tree} -m other && git update-ref refs/heads/other HEAD", fx.main, "refused", "pathspec checkout does not become a branch switch");
await row("git checkout -b topic || git checkout main; git update-ref refs/heads/topic HEAD^", fx.main, "refused", "or conditional switch keeps the possible current branch");
await row("git checkout -b topic || git checkout -b other && git update-ref refs/heads/topic HEAD^", fx.main, "refused", "or then and keeps the skipped switch state");
await row("git checkout -b topic && git checkout linked && git checkout fooBbar; git update-ref refs/heads/topic HEAD^", fx.main, "refused", "and conditional switch keeps the possible current branch");
await row("git checkout --conflict diff3 plainTopic && git update-ref refs/heads/plainTopic HEAD", fx.main, "refused", "track plain checkout after a valued conflict option");
await row("git checkout -p --unified 3 plainTopic && git update-ref refs/heads/plainTopic HEAD", fx.main, "refused", "track plain checkout after a valued unified option");
await row("git checkout --orphan=orphanTopic && git update-ref refs/heads/orphanTopic HEAD", fx.main, "refused", "track an orphan branch created with an attached value");
await row("git checkout -b topic && git checkout -b other && git checkout - && git update-ref refs/heads/topic HEAD", fx.main, "refused", "previous branch is unknown after checkout dash");
await row("git checkout -b topic && git checkout --detach && git update-ref refs/heads/topic HEAD", fx.main, "allowed", "detached branch is no longer current");
await row("git checkout -B topic && git update-ref refs/heads/topic HEAD", fx.main, "refused", "force-created current update-ref");
await row("git switch -c topic && git switch -C topic", fx.main, "refused", "new current branch switch");

await row(
  `git commit-tree HEAD^{tree} -m base && git update-ref refs/heads/main HEAD`,
  fx.main,
  "refused",
  "commit-tree plus main update-ref",
);
await row("git update-ref refs/heads/linked HEAD", fx.main, "refused", "update linked branch");
await row("git update-ref refs/heads/main HEAD", fx.worktree, "allowed", "linked worktree is outside the main-only refusal");
await row("git update-ref refs/heads/linked HEAD", fx.worktree, "allowed", "linked branch update stays allowed");
await row("git update-ref refs/heads/topic HEAD", fx.worktree, "allowed", "update unprotected branch from linked worktree");
await row("git branch -f main", fx.worktree, "allowed", "linked branch forcing is not judged");
await row("git branch -f topic", fx.worktree, "allowed", "force unprotected branch from linked worktree");
await row("git checkout -B main", fx.worktree, "allowed", "linked force-checkout is not judged");
await row("git switch -C main", fx.worktree, "allowed", "linked force-switch is not judged");
await row("git update-ref refs/heads/main HEAD", fx.outside, "allowed", "outside repository has its own main");
await row("git update-ref --stdin", fx.outside, "allowed", "outside stdin update-ref");
await row("git branch -f $BRANCH", fx.outside, "allowed", "outside dynamic branch target");
await row(`git -C ${fx.worktree} checkout -B topic && git -C ${fx.main} update-ref refs/heads/topic HEAD`, fx.main, "refused", "track a branch checked out in a linked worktree");
await row(`git -C ${fx.worktree} checkout -B $BRANCH && git -C ${fx.main} checkout -b known && git -C ${fx.main} update-ref refs/heads/topic HEAD`, fx.main, "refused", "unknown linked branch stays fail-closed after a known main checkout");
await row(`git -C ${fx.worktree} checkout -b topic && git -C ${fx.main} update-ref refs/heads/linked HEAD`, fx.main, "allowed", "branch no longer checked out after a linked switch");
await row("git update-ref -m message refs/heads/main HEAD", fx.main, "refused", "update main behind an update-ref message option");
await row("git update-ref --stdin", fx.main, "refused", "stdin update-ref");
await row("git update-ref --stdin", fx.worktree, "allowed", "linked stdin update-ref is not judged");
await row("git commit-tree HEAD^{tree} -m base", fx.main, "allowed", "commit-tree alone");
await row("git merge topic", fx.main, "allowed", "merge residual is not a repository alias");
await row("git status --short", fx.main, "allowed", "status residual is not a repository alias");
await row("git cherry-pick HEAD", fx.main, "allowed", "cherry-pick residual");

const linkedProtected = await rootCheckoutCommitRefusal(
  `git -C ${fx.main} add -A`,
  fx.worktree,
  gitAsk,
  process.env,
  contextOf(fx.worktree),
);
assert(linkedProtected.refused !== undefined, "a child protected by a linked worktree still refuses its main checkout");

const wrongCheckout = await rootCheckoutCommitRefusal(
  "git add -A",
  fx.main,
  gitAsk,
  process.env,
  contextOf(fx.outside),
);
assert(wrongCheckout.refused === undefined, "mutant protecting the wrong checkout allows the old main add");

const refusal = await rootCheckoutCommitRefusal("git add -A", fx.main, gitAsk, process.env, context);
assert(
  refusal.refused?.reason.includes("protected main checkout") === true &&
    refusal.refused.reason.includes("every role"),
  "refusal names the protected main checkout and every-role rule",
);

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);

#!/usr/bin/env bun
/** Protected-main-checkout staging and branch-write regression rows. */

import { execFileSync } from "node:child_process";
import path from "node:path";
import { rootCheckoutCommitRefusal } from "../src/git-root-commit-guard.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { buildGitConfigFixture, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const fx = buildGitConfigFixture();
const context = contextOf(fx.main);
const ask = shippedExecutor();

execFileSync("git", ["branch", "topic"], { cwd: fx.main, env: gitTestEnv() });
execFileSync("git", ["config", "alias.ci", "commit"], { cwd: fx.main, env: gitTestEnv() });
for (const repo of [fx.main, fx.outside]) {
  execFileSync("git", ["config", "alias.chain", "ci"], { cwd: repo, env: gitTestEnv() });
  execFileSync("git", ["config", "alias.danger", "!git add -A"], { cwd: repo, env: gitTestEnv() });
}
const linkedGitDir = path.resolve(
  fx.worktree,
  execFileSync("git", ["rev-parse", "--git-dir"], {
    cwd: fx.worktree,
    encoding: "utf8",
    env: gitTestEnv(),
  }).trim(),
);

async function verdict(command: string, cwd: string): Promise<string> {
  const decision = await rootCheckoutCommitRefusal(command, cwd, ask, gitTestEnv(), context);
  if (decision.faulted === true) return "faulted";
  return decision.refused === undefined ? "allowed" : "refused";
}

async function row(command: string, cwd: string, expected: string): Promise<void> {
  const actual = await verdict(command, cwd);
  assert(actual === expected, `${command} from ${cwd}: got ${actual}, want ${expected}`);
}

for (const command of [
  "git add -A",
  "git commit -m base",
  "git commit-tree HEAD^{tree} -m base && git update-ref refs/heads/main HEAD",
  "git branch -f main",
  "git checkout -B main",
  "git switch -C main",
]) {
  await row(command, fx.main, "refused");
}

await row("git branch -f linked", fx.main, "refused");
await row("git branch -f topic", fx.main, "allowed");
await row("git checkout -b new-topic", fx.main, "allowed");
await row("git switch -c another-topic", fx.main, "allowed");
await row("git ci -m base", fx.main, "refused");
await row("git ci -m base", fx.worktree, "allowed");
await row("git danger", fx.outside, "refused");
await row("git chain -m base", fx.outside, "refused");
await row("git unknown", fx.outside, "allowed");
await row("git commit --dry-run -m base", fx.main, "allowed");
await row("git commit --dry-run --no-dry-run -m base", fx.main, "refused");
await row("git add -A", fx.worktree, "allowed");
await row("git commit -m base", fx.worktree, "allowed");
await row("git add -A", fx.outside, "allowed");
await row("git commit -m base", fx.outside, "allowed");
await row(`git -C ${fx.main} add -A`, fx.outside, "refused");
await row(`git --git-dir=${fx.gitDir} commit -m base`, fx.outside, "refused");
await row(`GIT_DIR=${fx.gitDir} git commit -m base`, fx.outside, "refused");
await row(`export GIT_DIR=${fx.gitDir}; env -i git add -A`, fx.main, "refused");
await row(`export GIT_DIR=${fx.gitDir}; env -u GIT_DIR git add -A`, fx.outside, "allowed");
await row(`env -i GIT_DIR=${fx.outsideGitDir} git add -A`, fx.main, "allowed");
await row(`env -i GIT_DIR=${fx.gitDir} git add -A`, fx.outside, "refused");
{
  const inherited = { ...gitTestEnv(), GIT_DIR: fx.gitDir };
  const redirected = await rootCheckoutCommitRefusal(
    "git add -A",
    fx.outside,
    ask,
    inherited,
    context,
  );
  assert(redirected.refused !== undefined, "an inherited GIT_DIR redirects the target");
  const cleared = await rootCheckoutCommitRefusal(
    "env -i git add -A",
    fx.outside,
    ask,
    inherited,
    context,
  );
  assert(cleared.refused === undefined, "env -i clears an inherited GIT_DIR");
}
{
  const inherited = {
    ...gitTestEnv(),
    GIT_INDEX_FILE: path.join(fx.gitDir, "index"),
  };
  for (const command of ["env -i git add -A", "env -u GIT_INDEX_FILE git add -A"]) {
    const cleared = await rootCheckoutCommitRefusal(
      command,
      fx.outside,
      ask,
      inherited,
      context,
    );
    assert(cleared.refused === undefined, `${command} clears the inherited index override`);
  }
}
await row(`cd ${fx.main} && git add -A`, fx.outside, "refused");
await row(`cd ${fx.main} & git add -A`, fx.outside, "allowed");
await row(`export GIT_DIR=${fx.gitDir} & git add -A`, fx.outside, "allowed");
await row(`export GIT_DIR=${fx.gitDir} | cat; git add -A`, fx.outside, "allowed");
await row(`export GIT_DIR=${fx.gitDir} && git add -A`, fx.outside, "refused");
await row("git add -A", fx.nonrepo, "refused");
await row("git add -A", fx.nested, "refused");
await row("git add -A", fx.symlink, "refused");
await row("oo git add -A", fx.main, "refused");
await row("oo git add -A", fx.worktree, "allowed");
await row("time -p git add -A", fx.main, "refused");
await row("echo 'add -A' | xargs git", fx.main, "refused");
await row("coproc git add -A", fx.main, "refused");
await row("coproc JOB git add -A", fx.main, "refused");
await row("command coproc JOB git add -A", fx.main, "refused");
await row("G=git; $G add -A", fx.main, "refused");
await row("G=git; $G", fx.main, "refused");
await row("G=git; $G ci -m base", fx.main, "refused");
await row(`G=git; $G -C ${fx.main} add -A`, fx.outside, "refused");
await row(`command export GIT_DIR=${fx.gitDir}; git add -A`, fx.outside, "refused");
await row(`builtin export GIT_DIR=${fx.gitDir}; git add -A`, fx.outside, "refused");
await row("sudo git add -A", fx.main, "refused");
await row("sudo git add -A", fx.outside, "allowed");
await row(`GIT_DIR=${fx.outsideGitDir} sudo git add -A`, fx.main, "refused");
await row(`sudo --chdir ${fx.main} git add -A`, fx.outside, "refused");
await row(`doas -C ${fx.main} git add -A`, fx.outside, "refused");
await row("bash -c 'git add -A'", fx.main, "refused");
await row("bash <<'EOF'\ngit add -A\nEOF", fx.main, "refused");
await row("cat <<'EOF'\ngit add -A\nEOF", fx.main, "allowed");
await row(`env -C ${fx.main} git add -A`, fx.outside, "refused");
await row(`env -C${fx.main} git add -A`, fx.outside, "refused");
await row(`env --chdir=${fx.main} git add -A`, fx.outside, "refused");
await row(`env -C ${fx.worktree} git add -A`, fx.main, "allowed");
await row("git commit -m --dry-run", fx.main, "refused");
await row("git commit --status", fx.main, "allowed");
await row("git commit --status -m base", fx.main, "refused");
await row("git branch -fv main", fx.main, "refused");
await row("git branch --forc main HEAD", fx.main, "refused");
await row("git checkout -B topic -B main", fx.main, "refused");
await row("git switch -C topic -C main", fx.main, "refused");
await row("git checkout -B topic", fx.main, "allowed");
await row("git switch --force-c main", fx.main, "refused");
await row("git switch -qC main", fx.main, "refused");
await row("git checkout -b topic && git branch -f topic", fx.main, "refused");
await row("git checkout -b topic && git branch -f other", fx.main, "allowed");
await row(
  `git worktree add -b new-topic ${fx.root}/newlinked; git update-ref refs/heads/new-topic HEAD`,
  fx.main,
  "refused",
);
await row("git update-ref refs/heads/main HEAD", fx.worktree, "allowed");
await row("git branch -f main", fx.worktree, "allowed");
await row("git checkout -B main", fx.worktree, "allowed");
await row("git switch -C main", fx.worktree, "allowed");
await row("git update-ref --stdin", fx.worktree, "allowed");
await row("git update-ref refs/heads/main HEAD", fx.outside, "allowed");
await row("git branch -f main", fx.outside, "allowed");
await row("git update-ref refs/heads/linked HEAD", fx.main, "refused");
await row("git update-ref --stdin", fx.main, "refused");
await row("git branch -f $BRANCH", fx.main, "refused");
await row("git branch -f $BRANCH", fx.outside, "allowed");
await row("O='-f main'; git branch $O", fx.main, "refused");
await row("O='-B main'; git checkout $O", fx.main, "refused");
await row("O='-C main'; git switch $O", fx.main, "refused");
await row("git checkout -b $BRANCH", fx.main, "allowed");
await row("git commit-tree HEAD^{tree} -m base", fx.main, "allowed");
await row("git merge topic", fx.main, "allowed");
await row("git cherry-pick HEAD", fx.main, "allowed");
await row(`git --git-dir=${linkedGitDir} add -A`, fx.main, "allowed");
await row(`cd ${fx.main}; if false; then cd ${fx.outside}; fi; git add -A`, fx.outside, "refused");
await row(`f() { git add -A; }; cd ${fx.main}; f`, fx.outside, "refused");
await row(`f() { git add -A; }; cd ${fx.worktree}; f`, fx.main, "allowed");
await row(`f() { git add -A; }; cd ${fx.outside}; f`, fx.main, "allowed");
await row(`f() { g() { git add -A; }; }; f; cd ${fx.main}; g`, fx.outside, "refused");
await row("f() { git add -A; }; f; f() { echo safe; }", fx.main, "refused");
await row("f() { echo safe; }; f; f() { git add -A; }", fx.main, "allowed");
await row(`echo "$(git add -A)" && cd ${fx.outside}`, fx.main, "refused");
await row(
  `git checkout main && echo "$(git checkout -b topic)" && git update-ref refs/heads/topic HEAD^`,
  fx.main,
  "refused",
);
await row(
  "git checkout -b other && git checkout tracked.txt && git update-ref refs/heads/other HEAD",
  fx.main,
  "refused",
);
await row(
  `D=${fx.main}; git -C $D checkout -b topic; git -C ${fx.main} branch -f topic`,
  fx.outside,
  "refused",
);

const linkedProtected = await rootCheckoutCommitRefusal(
  `git -C ${fx.main} add -A`,
  fx.worktree,
  ask,
  gitTestEnv(),
  contextOf(fx.worktree),
);
assert(
  linkedProtected.refused !== undefined,
  "a linked protected root still protects its main checkout",
);

const unresolvedCheckout = await rootCheckoutCommitRefusal(
  "git add -A",
  fx.main,
  ask,
  gitTestEnv(),
  { protectedRoot: () => "" },
);
assert(
  unresolvedCheckout.refused !== undefined,
  "an unresolved protected checkout fails closed instead of resolving the empty path to the process cwd",
);

const wrongCheckout = await rootCheckoutCommitRefusal(
  "git add -A",
  fx.main,
  ask,
  gitTestEnv(),
  contextOf(fx.outside),
);
assert(
  wrongCheckout.refused === undefined,
  "the mutant protecting the wrong checkout allows the old write",
);

const refusal = await rootCheckoutCommitRefusal("git add -A", fx.main, ask, gitTestEnv(), context);
assert(
  refusal.refused?.reason.includes("protected main checkout") === true &&
    refusal.refused.reason.includes("every role"),
  "the refusal names the protected main checkout and every-role rule",
);

// Repository selection follows git's last-option-wins rule, not the first spelling.
await row(
  `git --git-dir=${fx.outsideGitDir} --git-dir=${fx.gitDir} add -A`,
  fx.outside,
  "refused",
);
await row(
  `git --git-dir=${fx.gitDir} --git-dir=${fx.outsideGitDir} add -A`,
  fx.outside,
  "allowed",
);

// An assignment to an already-exported variable remains exported in the shell.
await row(
  `export GIT_DIR=${fx.outsideGitDir}; GIT_DIR=${fx.gitDir}; git add -A`,
  fx.outside,
  "refused",
);
await row(
  `export GIT_DIR=${fx.gitDir}; GIT_DIR=${fx.outsideGitDir}; git add -A`,
  fx.main,
  "allowed",
);
await row(`declare -x GIT_DIR=${fx.gitDir}; git add -A`, fx.outside, "refused");
await row(`NAME=GIT_DIR; declare -x $NAME=${fx.gitDir}; git add -A`, fx.outside, "refused");
await row(`set -a; GIT_DIR=${fx.gitDir}; git add -A`, fx.outside, "refused");
await row(`set -ae; GIT_DIR=${fx.gitDir}; git add -A`, fx.outside, "refused");
await row(`set -o allexport; GIT_DIR=${fx.gitDir}; git add -A`, fx.outside, "refused");

// A skipped cd/export must not redirect the repository seen by a later call.
await row(`false && cd ${fx.outside}; git add -A`, fx.main, "refused");
await row(`false && export GIT_DIR=${fx.outsideGitDir}; git add -A`, fx.main, "refused");
await row(`cd ${fx.outside} && false; git add -A`, fx.main, "refused");
await row(`cd ${fx.outside} && git add -A`, fx.outside, "allowed");
await row(`true && cd ${fx.outside}; git add -A`, fx.main, "allowed");

// Worktree creation checks out its new branch in the new linked worktree.
await row(
  `git worktree add -b new-topic ${fx.root}/newlinked && git checkout -b known && git update-ref refs/heads/new-topic HEAD`,
  fx.main,
  "refused",
);
await row(
  `git worktree add -b new-topic ${fx.root}/newlinked && git checkout -b known && git branch -f new-topic`,
  fx.main,
  "refused",
);

// Namespace wrappers with a working-directory option are unreadable, not a
// reason to judge the git call from the wrapper's original cwd.
await row(`nsenter -w ${fx.main} git add -A`, fx.outside, "refused");
await row(`nsenter -w${fx.main} git add -A`, fx.outside, "refused");
await row(`unshare -w ${fx.main} git add -A`, fx.outside, "refused");
await row(`unshare -w${fx.main} git add -A`, fx.outside, "refused");

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);

#!/usr/bin/env bun
/** Adversarial regressions for the protected-main-checkout guard. */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { rootCheckoutCommitRefusal } from "../src/git-root-commit-guard.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { buildGitConfigFixture, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import { withEnv } from "./lib/git-config-guard-harness.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const fx = buildGitConfigFixture();
const context = contextOf(fx.main);
const ask = shippedExecutor();

async function row(
  command: string,
  cwd: string,
  expected: string,
  env: NodeJS.ProcessEnv = gitTestEnv(),
): Promise<void> {
  const decision = await rootCheckoutCommitRefusal(command, cwd, ask, env, context);
  const actual = decision.faulted === true ? "faulted" : decision.refused === undefined ? "allowed" : "refused";
  assert(actual === expected, `${command} from ${cwd}: got ${actual}, want ${expected}`);
}

// A definition is not a command boundary merely because the preceding token is a
// keyword. These definitions run before the later cd and call.
await row(`if true; then f() { git add -A; }; fi; cd ${fx.main}; f`, fx.outside, "refused");
await row(`if false; then :; else f() { git add -A; }; fi; cd ${fx.main}; f`, fx.outside, "refused");
await row(
  `while true; do f() { git add -A; }; break; done; cd ${fx.main}; f`,
  fx.outside,
  "refused",
);
await row(`if true; then function f { git add -A; }; fi; cd ${fx.main}; f`, fx.outside, "refused");

// A .git file can make git report a different toplevel while using the main
// checkout's administrative directory and index.
const aliasDir = path.join(fx.main, "alias-probe");
mkdirSync(aliasDir, { recursive: true });
writeFileSync(path.join(aliasDir, ".git"), `gitdir: ${fx.gitDir}\n`);
await row(`git -C ${aliasDir} add -A`, fx.outside, "refused");

// --force is checkout's own boolean option, not an abbreviation of -B/-C's
// --force-create option.
await row("git checkout --force main", fx.main, "allowed");
await row("git switch --force main", fx.main, "allowed");

// A background or skipped branch change cannot make a later foreground ref
// write definite-safe.
await row(
  "git checkout -b race-topic; (sleep 1; git checkout --detach) & true && git update-ref refs/heads/race-topic HEAD^",
  fx.main,
  "refused",
);
await row(
  `if false; then git -C ${fx.worktree} checkout --detach; fi && git update-ref refs/heads/linked HEAD`,
  fx.main,
  "refused",
);

// Alias lookup must use the named bare repository, and an index override must
// not be skipped when an alias cannot be resolved.
const bare = path.join(fx.root, "bare.git");
execFileSync("git", ["init", "--bare", "-q", bare], { cwd: fx.outside, env: gitTestEnv() });
execFileSync("git", ["config", "alias.foo", "add -A"], { cwd: bare, env: gitTestEnv() });
await row(
  `GIT_DIR=${bare} GIT_WORK_TREE=${fx.main} GIT_INDEX_FILE=${path.join(fx.gitDir, "index")} git foo`,
  fx.outside,
  "refused",
);

// Tilde and $HOME are expanded by the shell after earlier exports, not while
// the whole command is lexed.
await withEnv({ HOME: fx.worktree }, async () => {
  const env = { ...gitTestEnv(), HOME: fx.worktree };
  await row(`export HOME=${fx.main}; git -C ~ add -A`, fx.outside, "refused", env);
  await row(`export HOME=${fx.main}; git -C $HOME add -A`, fx.outside, "refused", env);
  await row(`declare -x HOME=${fx.main}; git -C ~ add -A`, fx.outside, "refused", env);
});

// GNU env accepts unambiguous long-option abbreviations for --chdir.
await row(`env --chd ${fx.main} git add -A`, fx.outside, "refused");
await row(`env --chd=${fx.main} git add -A`, fx.outside, "refused");
await row(`env --chd ${fx.worktree} git add -A`, fx.main, "allowed");

// Aliases from the command's global config and wrappers with absolute or
// value-taking spellings must not hide a protected staging write.
const global = path.join(fx.root, "global-config");
writeFileSync(global, `[alias]\n  proofdanger = !git -C ${fx.main} add -A\n`);
await row(`GIT_CONFIG_GLOBAL=${global} git proofdanger`, fx.outside, "refused");
await row("git proofdanger", fx.outside, "refused", {
  ...gitTestEnv(),
  GIT_CONFIG_GLOBAL: global,
});
await row(`export GIT_CONFIG_GLOBAL=${global}; git proofdanger`, fx.outside, "refused");
await row("/usr/bin/time git add -A", fx.main, "refused");
await row("sudo --close-from 2 git add -A", fx.main, "refused");

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);

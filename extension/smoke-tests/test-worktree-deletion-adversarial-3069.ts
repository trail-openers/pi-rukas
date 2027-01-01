#!/usr/bin/env bun
/** Adversarial regressions for the #3069 worktree deletion guard. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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

const base = mkdtempSync(path.join(os.tmpdir(), "pi-rukas-3069-adversarial-"));
process.on("exit", () => rmSync(base, { recursive: true, force: true }));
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
const foreign = path.join(repo, "foreign");
const broken = path.join(base, "broken");
const missing = path.join(base, "missing");
for (const tree of [own, foreign, broken, missing])
  git(repo, "worktree", "add", "-q", "--detach", tree, "HEAD");
const deep = path.join(repo, "sub", "deep");
mkdirSync(deep, { recursive: true });
writeFileSync(path.join(broken, "secret.txt"), "broken\n");
writeFileSync(path.join(missing, "secret.txt"), "missing\n");
writeFileSync(path.join(broken, ".git"), "not a gitdir\n");
rmSync(path.join(missing, ".git"));

const ownEnv = {
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_WRITE_ROOT: own,
  PI_ENSEMBLE_WRITE_REPO: repo,
  PI_ENSEMBLE_WRITE_SCRATCH: path.join(base, "scratch"),
  PI_ENSEMBLE_CHILD_TMP: path.join(base, "child-tmp"),
  HOME: base,
  TMPDIR: base,
};
mkdirSync(ownEnv.PI_ENSEMBLE_WRITE_SCRATCH);
mkdirSync(ownEnv.PI_ENSEMBLE_CHILD_TMP);
const ops = fakePi();
registerDeletionGuard(ops, {
  env: { PI_ENSEMBLE_ROLE: "ops", HOME: base, TMPDIR: base },
  cwd: deep,
  roots: { cwd: deep, labels: [repo], allowed: [repo], repoRoot: repo },
  repoRoot: repo,
});
const developer = fakePi();
registerDeletionGuard(developer, { env: ownEnv, cwd: own });

const wrapperResult = await toolCall(developer, `env -u git rm -rf ${foreign}`);
assert(wrapperResult?.block === true, "an env option value cannot hide the remover");
const dotdotLink = path.join(own, "dotdot-link");
symlinkSync(foreign, dotdotLink, "dir");
for (const target of [`${dotdotLink}/../foreign`, "dotdot-link/../foreign"]) {
  const result = await toolCall(developer, `rm -rf ${target}`);
  assert(result?.block === true, `a symlink/.. target is resolved before ownership: ${target}`);
}

const unscoped = fakePi();
registerDeletionGuard(unscoped, {
  env: ownEnv,
  cwd: base,
  roots: { cwd: base, labels: [base], allowed: [base], repoRoot: null },
});

const cleanResult = await toolCall(
  ops,
  `git -C ${repo}/sub clean -ffdx ../foreign`,
);
assert(cleanResult?.block === true, "git clean resolves path operands after -C");

const aliasResult = await toolCall(
  ops,
  `shopt -s expand_aliases\nalias d='rm -rf ${foreign}'\nd`,
);
assert(aliasResult?.block === true, "a multiline alias cannot hide rm");

const link = path.join(own, "link");
const symlinkResult = await toolCall(
  developer,
  `ln -s ${foreign} ${link}; git -C ${link} clean -fdx`,
);
assert(symlinkResult?.block === true, "a same-call symlink cannot redirect git clean");

for (const [tree, name] of [
  [broken, "unreadable"],
  [missing, "missing"],
] as const) {
  const rootResult = await toolCall(unscoped, `rm -rf ${tree}`);
  assert(
    rootResult?.block === true && rootResult.reason.includes("listing"),
    `an unresolved ${name} worktree root fails closed`,
  );
  const childResult = await toolCall(unscoped, `rm -f ${tree}/secret.txt`);
  assert(
    childResult?.block === true && childResult.reason.includes("listing"),
    `an unresolved ${name} worktree descendant fails closed`,
  );
}

const ancestorResult = await toolCall(unscoped, `rm -rf ${base}`);
assert(
  ancestorResult?.block === true && ancestorResult.reason.includes("listing"),
  "deleting a broad root with unresolved registered trees fails closed",
);

const unloggedRepo = path.join(base, "unlogged");
const unloggedTarget = path.join(unloggedRepo, ".worktrees", "foreign");
const allowed = path.join(base, "allowed");
mkdirSync(unloggedTarget, { recursive: true });
mkdirSync(allowed);
const unlogged = fakePi();
registerDeletionGuard(unlogged, {
  env: ownEnv,
  cwd: allowed,
  roots: { cwd: allowed, labels: [allowed], allowed: [allowed], repoRoot: null },
});
const unloggedResult = await toolCall(unlogged, `rm -rf ${unloggedTarget}`);
assert(unloggedResult?.block === true, "an unresolved foreign .worktrees target is refused");
const unloggedRecord = readFileSync(
  path.join(unloggedRepo, ".pi", "work-state", "worktree-deletions.jsonl"),
  "utf8",
);
assert(
  unloggedRecord.includes(unloggedTarget) && unloggedRecord.includes("refused"),
  "an unresolved refused .worktrees deletion is still attributed",
);

// A registered lexical worktree name remains foreign even when a symlink makes
// its real path coincide with the child's own tree.
const alias = path.join(repo, ".worktrees", "alias");
git(repo, "worktree", "add", "-q", "--detach", alias, "HEAD");
rmSync(alias, { recursive: true, force: true });
symlinkSync(own, alias, "dir");
const lexicalResult = await toolCall(developer, `rm -rf ${alias}`);
assert(lexicalResult?.block === true, "lexical and real worktree ownership cannot be mixed");

console.log(`\nexit ${exit}`);
process.exit(exit);

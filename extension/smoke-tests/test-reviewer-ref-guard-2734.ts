#!/usr/bin/env bun
/** Reviewer ref-moving git boundary (#2734), driven through the real fence. */

import assert from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewerGitGuardEnabled } from "../src/reviewer-scratch-home.ts";
import { CHILD_TMP_ENV } from "../src/write-fence-deletion.ts";
import { readWriteFenceRefusals } from "../src/write-fence-log.ts";
import { firstReviewerRefMove } from "../src/write-fence-reviewer-git.ts";
import {
  REVIEWER_REF_MOVE_LOG_TOKEN,
  REVIEWER_REF_MOVE_REASON,
  firstReviewerWriteOutside,
  registerReviewerWriteGuard,
  reviewerRefusalText,
  reviewerRootsFrom,
} from "../src/write-fence-reviewer.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const root = mkdtempSync(path.join(tmpdir(), "reviewer-ref-2734-"));
const worktree = path.join(root, "wt");
const scratch = path.join(root, "scratch");
const outside = path.join(root, "outside");
for (const dir of [worktree, scratch, outside]) mkdirSync(dir, { recursive: true });
const roots = reviewerRootsFrom(
  { [CHILD_TMP_ENV]: scratch, PI_ENSEMBLE_REVIEWER_UNISOLATED: "1" },
  worktree,
);

const mutations: Array<[string, string]> = [
  ["git commit -m probe", "commit"],
  ["git -C /tmp/x branch probe", "branch"],
  ["git checkout -b probe", "checkout"],
  ["git switch -c probe", "switch"],
  ["git reset --hard", "reset"],
  ["git stash push -m probe", "stash"],
  ["git update-ref refs/heads/probe HEAD", "update-ref"],
  ["git commit-tree HEAD", "commit-tree"],
  ["git am", "am"],
  ["git cherry-pick HEAD", "cherry-pick"],
  ["git rebase main", "rebase"],
  ["git merge main", "merge"],
  ["git stash pop", "stash"],
  ["git apply --index", "apply"],
  ["cd /tmp && git commit -m probe", "commit"],
  ["npm test; git add -A && git commit -m probe", "commit"],
  ["sh -c 'git commit -m probe'", "commit"],
  ['sh -c "git $CMD"', "sh"],
  ['eval "$CMD"', "eval"],
  ["printf 'git commit -m probe\\n' | sh", "sh"],
  ["strace -p 1 git commit -m probe", "commit"],
  ["sudo -u nobody git branch probe", "branch"],
  ["sh -c 'git commit -m \"unterminated'", "git"],
  ["eval 'git branch probe'", "branch"],
  ["echo x | xargs git commit -m probe", "commit"],
  ["find . -exec git commit -m probe \\;", "commit"],
  ["find . -exec git status ; -exec git commit -m probe ;", "commit"],
  ["echo $(git reset --hard)", "reset"],
  ["env -S 'git switch -c probe'", "switch"],
  ['node -e \'require("child_process").execSync("git commit -m probe")\'', "commit"],
  ["git -C /tmp/x tag probe", "tag"],
  ["git symbolic-ref HEAD refs/heads/probe", "symbolic-ref"],
  ["git symbolic-ref -d HEAD", "symbolic-ref"],
  ["git reflog expire --expire=now --all", "reflog"],
  ['python3 -c \'import subprocess; subprocess.run(["git", "commit"])\'', "commit"],
  ["bash <<EOF\ngit branch probe\nEOF", "branch"],
  ['python3 <<EOF\nimport subprocess; subprocess.run(["git", "commit"])\nEOF', "commit"],
  ["git pack-refs --all", "pack-refs"],
  ["git filter-branch --probe", "filter-branch"],
  ["git notes add -m probe", "notes"],
  ["git replace probe HEAD", "replace"],
  ["git remote rename origin upstream", "remote"],
  ["git worktree add probe", "worktree"],
  ["git submodule update --init", "submodule"],
  ["git bisect start", "bisect"],
  ["git checkout -b probe -- .", "checkout"],
  ["git tag -m -h probe", "tag"],
  ["git checkout -Bprobe -- .", "checkout"],
  ["git checkout --branch probe -- .", "checkout"],
  ["git remote remove origin", "remote"],
  ["coproc git branch probe", "branch"],
  ["git -c alias.run=commit run", "run"],
  ["git unknown-subcommand", "unknown-subcommand"],
  ["git push origin probe", "push"],
  ["git fetch origin", "fetch"],
  ["git checkout main", "checkout"],
  ["git branch probe", "branch"],
];
for (const [command, subcommand] of mutations) {
  const hit = firstReviewerWriteOutside(command, roots);
  assert.ok(hit !== undefined, `refused: ${command}`);
  assert.equal(hit.command, command, `full command is driver-side evidence: ${command}`);
  assert.equal(hit.subcommand, subcommand, `subcommand: ${command}`);
  assert.ok(hit.reason.includes(REVIEWER_REF_MOVE_REASON), `production reason: ${command}`);
  assert.ok(hit.reason.includes(subcommand), `reason names the actual subcommand: ${command}`);
  const text = reviewerRefusalText(roots, hit.reason, hit.token);
  assert.ok(text.startsWith("Refused:") && text.includes(REVIEWER_REF_MOVE_REASON));
  assert.ok(text.includes(command), `child refusal names the offending command: ${command}`);
  assert.ok(
    !text.includes("Your roots"),
    `refusal names the ref boundary, not a path root: ${command}`,
  );
}

const reads = [
  "git status --porcelain",
  "git log --oneline -n 5",
  "git diff",
  "git show",
  "git rev-parse HEAD",
  "git ls-files",
  "git cat-file -p HEAD",
  "git blame",
  "git grep x",
  "git describe",
  "git shortlog",
  "git ls-tree",
  "git rev-list",
  "git for-each-ref",
  "git config --get user.name",
  "git format-patch -1",
  "git name-rev",
  "git show-ref",
  "git branch --list",
  "git branch --format=%(refname)",
  "git branch -vv",
  "git branch -a",
  "git tag -l",
  "git tag --format=%(refname)",
  "git tag -n5",
  "git tag",
  "git stash list",
  "git stash show",
  "git reflog",
  "git reflog show",
  "git symbolic-ref --short HEAD",
  "git reflog --all",
  "git notes --ref refs/notes/review list",
  "git switch --help",
  "git checkout --pathspec-from-file=x -- .",
  "cat <<EOF\ngit commit -m probe\nEOF",
  "git bisect log",
  "git notes list",
  "git replace -l",
  "git remote -v",
  "git worktree list",
  "git submodule status",
  "git apply",
  "git checkout -- .",
  "git checkout --no-guess -- .",
  "echo git commit",
];
for (const command of reads) {
  assert.equal(firstReviewerWriteOutside(command, roots), undefined, `allowed: ${command}`);
}
for (const command of [
  "CMD='git commit -m probe'; $CMD",
  "CMD=git; $CMD branch probe",
  "node -e 'eval(atob(\"Z2l0IGNvbW1pdCAtbSBwcm9iZQ==\"))'",
  `node -e 'require("child_process").execSync("git " + "commit -m probe")'`,
]) {
  const hit = firstReviewerWriteOutside(command, roots);
  assert.ok(hit !== undefined, `dynamic or encoded execution is refused: ${command}`);
  assert.ok(hit.reason.includes(command), `the refusal names the dynamic command: ${command}`);
}
// Deeply nested substitutions used to re-lex every suffix. Keep this valid
// read-only shape bounded without weakening the nested mutation cases above.
const nested = `${"echo $(".repeat(8000)}echo done${")".repeat(8000)}`;
const nestedStart = Date.now();
assert.equal(firstReviewerRefMove(nested), undefined, "nested read-only substitutions stay allowed");
assert.ok(Date.now() - nestedStart < 5000, "nested substitution walking is linear-bounded");
const deepMutation = `${"echo $(".repeat(40)}git commit -m probe${")".repeat(40)}`;
assert.ok(firstReviewerRefMove(deepMutation) !== undefined, "deep nesting cannot hide a mutation");
const deepRead = `${"echo $(".repeat(40)}git status --porcelain${")".repeat(40)}`;
assert.equal(firstReviewerRefMove(deepRead), undefined, "deep read-only git stays available");
// These interpreter bodies are reads to the ref rule. The older deletion
// reader independently refuses opaque subprocess targets, so assert this
// boundary at its own predicate rather than weakening that existing rule.
for (const command of [
  'python3 -c \'import subprocess; subprocess.run(["git", "status"])\'',
  "node -e 'console.log(\"git commit\")'",
]) {
  assert.equal(firstReviewerRefMove(command), undefined, `read-only interpreter body: ${command}`);
}

type Handler = (event: { toolName: string; input?: unknown }) => Promise<
  { block: boolean; reason?: string } | undefined
>;
function install(role: string, extra: Record<string, string> = {}, cwd = worktree): Handler[] {
  const hooks: Handler[] = [];
  registerReviewerWriteGuard(
    { on: (_event: string, handler: Handler) => hooks.push(handler) } as never,
    {
      env: {
        [CHILD_TMP_ENV]: scratch,
        PI_ENSEMBLE_WRITE_SCRATCH: scratch,
        PI_ENSEMBLE_ROLE: role,
        ...extra,
      } as never,
      cwd,
    },
  );
  return hooks;
}
for (const role of ["adversarial-developer", "code-review-specialist", "explore"]) {
  assert.equal(install(role).length, 1, `${role} has the reviewer fence`);
}
for (const role of ["developer", "ops", "lens-fix"]) {
  assert.equal(install(role).length, 0, `${role} is not a reviewer`);
}

const hooks = install("adversarial-developer");
const refused = await hooks[0]?.({ toolName: "bash", input: { command: "git commit -m probe" } });
assert.equal(refused?.block, true);
assert.ok(refused?.reason?.includes(REVIEWER_REF_MOVE_REASON));
assert.ok(refused?.reason?.includes("commit"));
assert.ok(
  refused?.reason?.includes("git commit -m probe"),
  "the child refusal echoes the offending command",
);
assert.ok(!refused?.reason?.includes("Your roots"), "the child refusal does not print a path root");
for (const command of [
  "git tag -m -h probe",
  "git checkout -Bprobe -- .",
  "coproc git branch probe",
  "CMD=git; $CMD branch probe",
  "node -e 'eval(atob(\"Z2l0IGNvbW1pdCAtbSBwcm9iZQ==\"))'",
]) {
  const result = await hooks[0]?.({ toolName: "bash", input: { command } });
  assert.equal(result?.block, true, `registered hook refuses: ${command}`);
}
const records = readWriteFenceRefusals(scratch);
const record = records.find((entry) => entry.path === REVIEWER_REF_MOVE_LOG_TOKEN);
assert.equal(record?.command, "git commit -m probe");
assert.equal(record?.subcommand, "commit");
assert.ok(record?.reason.includes(REVIEWER_REF_MOVE_REASON));
assert.ok(!record?.reason.includes("probe"), "the public log reason keeps message operands out");

const gitOff = install("adversarial-developer", { PI_ENSEMBLE_REVIEWER_GIT_GUARD: "0" });
assert.equal(gitOff.length, 1, "the git-specific off knob leaves the path fence registered");
assert.equal(
  await gitOff[0]?.({ toolName: "bash", input: { command: "git commit -m probe" } }),
  undefined,
  "the git-specific off knob explicitly restores the unguarded git arm",
);
assert.equal(
  (await gitOff[0]?.({ toolName: "bash", input: { command: `touch ${outside}/x` } }))?.block,
  true,
  "the path fence remains armed when only the git rule is off",
);
assert.equal(install("adversarial-developer", { PI_ENSEMBLE_REVIEWER_WRITE_GUARD: "0" }).length, 0);

// Drive the registered hook against a real repository and prove the reviewed
// HEAD did not move when the attempted commit was refused.
const repo = path.join(root, "repo");
mkdirSync(repo);
const git = (...args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], { env: gitTestEnv(), encoding: "utf8" });
git("init", "-q", "-b", "main");
git("config", "user.email", "review@example.com");
git("config", "user.name", "Review Test");
writeFileSync(path.join(repo, "tracked.txt"), "base\n");
git("add", "-A");
git("commit", "-q", "-m", "base");
const headBefore = git("rev-parse", "HEAD").trim();
const repoHooks = install("adversarial-developer", {}, repo);
const repoRefusal = await repoHooks[0]?.({
  toolName: "bash",
  input: { command: "git commit -m probe" },
});
assert.equal(repoRefusal?.block, true);
assert.equal(git("rev-parse", "HEAD").trim(), headBefore, "the refused commit left HEAD unchanged");

// The shared registration is counted, not merely present in source. Removing
// it makes the on/off counts equal and turns this test red.
const countHooks = (role: string, writeGuard: string): number => {
  const module = path.resolve(import.meta.dirname, "..", "src", "child-guards.ts");
  const helper = path.resolve(import.meta.dirname, "test-child-guards-helpers.ts");
  const script = `import childGuards from ${JSON.stringify(module)}; import { makeFakePi } from ${JSON.stringify(helper)}; const pi=makeFakePi(); childGuards(pi); console.log(pi.handlers.tool_call?.length ?? 0);`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PI_ENSEMBLE_ROLE: role,
    PI_ENSEMBLE_REVIEWER_WRITE_GUARD: writeGuard,
    PI_ENSEMBLE_REVIEWER_GIT_GUARD: "1",
    PI_ENSEMBLE_DISPATCH_CAPS: "0",
  };
  Reflect.deleteProperty(env, "PI_ENSEMBLE_WRITE_ROOT");
  Reflect.deleteProperty(env, "PI_ENSEMBLE_SUBAGENT_MODE");
  const result = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8" });
  assert.equal(result.status, 0, `count arm failed: ${result.stderr}`);
  return Number(result.stdout.trim().split("\n").at(-1));
};
const reviewerOn = await countHooks("adversarial-developer", "1");
const reviewerOff = await countHooks("adversarial-developer", "0");
assert.equal(reviewerOn, reviewerOff + 1, "the shared reviewer registration adds exactly one hook");
assert.equal(
  await countHooks("developer", "1"),
  await countHooks("developer", "0"),
  "developer hook count is untouched by the reviewer switch",
);
assert.equal(
  await countHooks("ops", "1"),
  await countHooks("ops", "0"),
  "ops hook count is untouched by the reviewer switch",
);

// Deliberate registration-removal mutant: mock only the reviewer registration
// out of the shared block and require the counted hook set to lose exactly one.
const sharedCount = (mutant: boolean): number => {
  const reviewerModule = path.resolve(import.meta.dirname, "..", "src", "write-fence-reviewer.ts");
  const sharedModule = path.resolve(import.meta.dirname, "..", "src", "subagent-guard-guards.ts");
  const helper = path.resolve(import.meta.dirname, "test-child-guards-helpers.ts");
  const mutantArm = mutant
    ? `const real=await import(${JSON.stringify(reviewerModule)}); mock.module(${JSON.stringify(reviewerModule)},()=>({...real,registerReviewerWriteGuard:()=>{}}));`
    : "";
  const script = `import { mock } from "bun:test"; ${mutantArm} const {registerModeIndependentGuards}=await import(${JSON.stringify(sharedModule)}); const {makeFakePi}=await import(${JSON.stringify(helper)}); process.env.PI_ENSEMBLE_ROLE="adversarial-developer"; process.env.PI_ENSEMBLE_REVIEWER_WRITE_GUARD="1"; process.env.PI_ENSEMBLE_REVIEWER_GIT_GUARD="1"; const pi=makeFakePi(); registerModeIndependentGuards(pi); console.log(pi.handlers.tool_call?.length ?? 0);`;
  const env = { ...process.env };
  Reflect.deleteProperty(env, "PI_ENSEMBLE_WRITE_ROOT");
  Reflect.deleteProperty(env, "PI_ENSEMBLE_SUBAGENT_MODE");
  const result = spawnSync(process.execPath, ["-e", script], { env, encoding: "utf8" });
  assert.equal(result.status, 0, `shared count arm failed: ${result.stderr}`);
  return Number(result.stdout.trim().split("\n").at(-1));
};
const sharedOn = sharedCount(false);
const sharedMutant = sharedCount(true);
assert.equal(
  sharedMutant,
  sharedOn - 1,
  "removing the registration makes the counted-hook canary go red",
);

assert.equal(reviewerGitGuardEnabled({}), true);
assert.equal(reviewerGitGuardEnabled({ PI_ENSEMBLE_REVIEWER_GIT_GUARD: "0" }), false);
const roleOffHooks: unknown[] = [];
registerReviewerWriteGuard(
  { on: (_event: string, handler: unknown) => roleOffHooks.push(handler) } as never,
  {
    env: {
      [CHILD_TMP_ENV]: scratch,
      PI_ENSEMBLE_CHILD_ROLE_ENV: "0",
    } as never,
    cwd: worktree,
  },
);
assert.equal(
  roleOffHooks.length,
  0,
  "PI_ENSEMBLE_CHILD_ROLE_ENV=0 leaves the reviewer git guard unregistered, not silently judging nothing",
);

rmSync(root, { recursive: true, force: true });
console.log("reviewer ref-moving git guard (#2734): all groups passed");

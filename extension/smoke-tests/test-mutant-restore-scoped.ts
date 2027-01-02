#!/usr/bin/env bun
/** A mutant restore must preserve every unrelated byte and every index entry. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { discardsUncommittedWork } from "../src/bash-command-parser.ts";
import { scanGitRestore } from "../src/bash-git-restore.ts";
import registerChildGuards from "../src/child-guards.ts";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { gitIn } from "./lib/git-worktree-fixture.ts";

let exit = 0;
function check(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(tmpdir(), "mutant-restore-"));
const wt = path.join(root, "repo");
mkdirSync(wt, { recursive: true });
const git = (...args: string[]): string => gitIn(wt, args);
const put = (rel: string, text: string): void => {
  const target = path.join(wt, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
};

/** The observable required by the issue, not the child's narration. */
function snapshot(): string {
  const status = git("status", "--porcelain", "-uall");
  const paths = [
    ...execFileSync("git", ["ls-files", "-z"], { cwd: wt, encoding: "utf8", env: gitTestEnv() }),
    ...execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
      cwd: wt,
      encoding: "utf8",
      env: gitTestEnv(),
    }),
  ]
    .join("")
    .split("\0")
    .filter((rel) => rel !== "")
    .sort();
  const hashes = paths.map((rel) => {
    const file = path.join(wt, rel);
    const hash = existsSync(file)
      ? createHash("sha256").update(readFileSync(file)).digest("hex")
      : "missing";
    return `${rel}:${hash}`;
  });
  return JSON.stringify({ status, index: git("write-tree"), hashes });
}

try {
  git("init", "-q", "-b", "main");
  put("src/mutant.ts", "base mutant target\n");
  put("src/other.ts", "base unrelated\n");
  put("src/staged.ts", "base staged\n");
  put("src/collision", "base collision\n");
  put("src/report.v1/a.ts", "report a\n");
  put("src/report.v1/b.ts", "report b\n");
  put("foo", "root blob\n");
  put("extension/foo/a.ts", "extension a\n");
  put("extension/foo/b.ts", "extension b\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  put("src/mutant.ts", "checkpointed target\n");
  git("add", "src/mutant.ts");
  git("commit", "-q", "-m", "wip: checkpoint");
  put("src/other.ts", "unrelated uncommitted edit\n");
  put("src/staged.ts", "staged edit\n");
  git("add", "src/staged.ts");
  put("notes/keep.txt", "untracked work to keep\n");
  const before = snapshot();

  // The doctrine's form: read HEAD's bytes for one path and write only that path.
  put("src/mutant.ts", "deliberate mutant\n");
  put("notes/mutant.tmp", "created by the mutant\n");
  const committed = execFileSync("git", ["show", "HEAD:src/mutant.ts"], {
    cwd: wt,
    env: gitTestEnv(),
  });
  writeFileSync(path.join(wt, "src/mutant.ts"), committed);
  rmSync(path.join(wt, "notes/mutant.tmp"), { force: true });
  assert.equal(snapshot(), before, "single-file restore changed unrelated bytes or index state");
  check(
    true,
    "single-file restore preserves the checkpoint, status, staged entry, untracked files, and bytes",
  );

  // Negative control: the same assertion fails when the restore touches the whole tree.
  put("src/mutant.ts", "deliberate mutant\n");
  put("notes/mutant.tmp", "created by the mutant\n");
  git("checkout", "HEAD", "--", ".");
  git("clean", "-fd");
  let wholeTreeAssertionFailed = false;
  try {
    assert.equal(snapshot(), before, "whole-tree restore preserved the tree");
  } catch {
    wholeTreeAssertionFailed = true;
  }
  check(wholeTreeAssertionFailed, "the equality assertion fails on a whole-tree restore mutant");

  git("rm", "--cached", "src/collision");
  rmSync(path.join(wt, "src/collision"), { force: true });
  put("src/collision/a.ts", "index a\n");
  put("src/collision/b.ts", "index b\n");
  git("add", "src/collision");
  check(
    scanGitRestore("git restore --staged src/collision", wt).unsafeRestore !== undefined,
    "a staged directory is not one file even when HEAD has a blob at that path",
  );

  rmSync(path.join(wt, "src/report.v1"), { recursive: true, force: true });
  check(
    scanGitRestore("git checkout HEAD -- src/report.v1", wt).unsafeCheckout !== undefined,
    "an absent dotted directory cannot be restored as one file",
  );
  check(
    scanGitRestore("git restore --source=HEAD -- src/report.v1", wt).unsafeRestore !== undefined,
    "an absent dotted directory cannot be restored by git restore",
  );
  check(
    scanGitRestore("git checkout HEAD -- src/report.v1/a.ts", wt).unsafeCheckout === undefined,
    "an absent single blob in the source tree remains restoreable",
  );
  check(
    scanGitRestore("cd /missing; git checkout HEAD -- src/report.v1/a.ts", wt).unsafeCheckout !==
      undefined,
    "a failed cd cannot change the restore path scope",
  );
  check(
    scanGitRestore(
      "cd extension && cd .. && (cd extension && git status) && git checkout HEAD -- src/report.v1",
      wt,
    ).unsafeCheckout !== undefined,
    "a subshell cd cannot change the outer restore path scope",
  );

  put("extension/foo/a.ts", "unrelated extension a\n");
  put("extension/foo/b.ts", "unrelated extension b\n");
  check(git("cat-file", "-t", "HEAD:foo") === "blob", "the collision starts with a root blob");
  check(
    git("cat-file", "-t", "HEAD:extension/foo") === "tree",
    "the -C target is a directory with unrelated edits",
  );
  check(
    scanGitRestore("git -C extension checkout HEAD -- foo", wt).unsafeCheckout !== undefined,
    "a -C checkout cannot mistake a root blob for its subdirectory target",
  );
  check(
    scanGitRestore("git -C extension restore --source=HEAD -- foo", wt).unsafeRestore !== undefined,
    "a -C restore cannot mistake a root blob for its subdirectory target",
  );

  rmSync(path.join(wt, "foo"), { force: true });
  mkdirSync(path.join(wt, "foo"));
  const keep = path.join(wt, "foo", "keep.txt");
  writeFileSync(keep, "unrelated uncommitted work\n");
  const previous = process.cwd();
  let refusal: string | undefined;
  try {
    process.chdir(wt);
    refusal = discardsUncommittedWork("git checkout HEAD -- foo");
  } finally {
    process.chdir(previous);
  }
  if (refusal === undefined) git("checkout", "HEAD", "--", "foo");
  check(existsSync(keep), "a directory collision cannot delete unrelated untracked work");
  check(
    scanGitRestore("git restore --source=HEAD -- foo", wt).unsafeRestore !== undefined,
    "a directory collision is not a single-file restore",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

// Drive the registered tool_call hooks, not just the predicate.
type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;
function fakePi(): { fake: ExtensionAPI; handlers: Handler[] } {
  const handlers: Handler[] = [];
  const fake = {
    on(name: string, fn: Handler) {
      if (name === "tool_call") handlers.push(fn);
    },
    registerTool: () => {},
    registerCommand: () => {},
  } as unknown as ExtensionAPI;
  return { fake, handlers };
}
async function call(
  handlers: readonly Handler[],
  command: string,
  nested = false,
): Promise<{ block?: boolean; reason?: string } | undefined> {
  const event = {
    toolName: "bash",
    input: { command },
    ...(nested ? { parentToolCallId: "codemode-1" } : {}),
  };
  for (const handler of handlers) {
    const result = (await handler(event, {})) as { block?: boolean; reason?: string } | undefined;
    if (result?.block === true) return result;
  }
  return undefined;
}

const refused = [
  "git checkout HEAD -- .",
  "git checkout HEAD -- src/",
  "git checkout HEAD -- extension/src",
  "git checkout HEAD -- src",
  "git checkout HEAD src",
  "git checkout src/",
  "git checkout ./src",
  "git checkout :src",
  "git checkout HEAD -- src/a.ts src/b.ts",
  "git restore --source=HEAD -- .",
  "git restore --source=HEAD -- extension/src",
  "git restore --source=HEAD -- src",
  "git restore --source=HEAD -- src/a.ts src/b.ts",
  "git restore --staged --source=HEAD -- src/a.ts",
  "git restore --source=HEAD -- src/a.ts && git restore --source=HEAD -- src/b.ts",
  "git checkout HEAD -- src/a.ts && git checkout HEAD -- src/b.ts",
  "git checkout HEAD -- src/a.ts && git restore --source=HEAD -- src/b.ts",
  "git checkout HEAD -- src/a.ts && git restore --staged src/b.ts",
  "bash -c 'git checkout HEAD -- .'",
  "cd extension && git checkout HEAD -- src",
  "git checkout $REF -- src/a.ts",
  "cd $DIR && git checkout HEAD -- src/a.ts",
  "git -C $DIR checkout HEAD -- src/a.ts",
  "git -C extension checkout HEAD -- AGENTS.md",
  "git -C extension restore --source=HEAD -- AGENTS.md",
  "git --work-tree=$DIR checkout HEAD -- src/a.ts",
  "git -C . --work-tree /tmp checkout HEAD -- AGENTS.md",
  "git -c core.foo=bar clean -fd",
  "git checkout $(git rev-parse HEAD) -- src/a.ts",
  "git checkout `git rev-parse HEAD` -- src/a.ts",
  "bash -c 'git checkout $(git rev-parse HEAD) -- src/a.ts'",
  "bash -c 'GIT_DIR=/other/.git git checkout HEAD -- AGENTS.md'",
  "git switch --discard-changes main",
  "git switch -f main",
  "git checkout HEAD --pathspec-from-file=- -- src/a.ts",
  "git restore --staged src/a.ts src/b.ts",
  "git restore --staged --pathspec-from-file=-",
  "git stash push -u",
  "git stash push --",
  "git stash save",
  "eval 'git checkout HEAD -- .'",
  "git reset",
  "git stash",
  "git reset --soft --hard HEAD",
  "git reset --hard --soft HEAD",
  "git reset --soft $MODE HEAD",
  "git clean $FLAGS",
  "export GIT=git; $GIT $CMD -- .",
  "export GIT=git; $GIT $CMD HEAD -- .",
  "eval $CMD",
  "bash -c $CMD",
  "GIT=git $GIT checkout HEAD -- .",
  "git $CMD checkout HEAD -- .",
  "FOO=bar git --config-env core.foo=FOO checkout HEAD -- .",
  "GIT_DIR=/tmp git checkout HEAD -- AGENTS.md",
  "GIT_WORK_TREE=/tmp git checkout HEAD -- AGENTS.md",
  "git -c core.worktree=/tmp checkout HEAD -- AGENTS.md",
  "git -c core.foo=bar checkout HEAD -- AGENTS.md",
  "git --config-env=core.foo=FOO checkout HEAD -- AGENTS.md",
  "cd /missing; git checkout HEAD -- AGENTS.md",
  "cd extension && cd .. && (cd extension && git status) && git checkout HEAD -- AGENTS.md",
  "node -e 'require(\"child_process\").execSync(\"git checkout HEAD -- .\")'",
  "git checkout -fb foo",
  "git checkout -fB foo",
  "git clean -d",
  "git clean -x",
  "git clean -en",
  "git clean -- AGENTS.md",
  "git --namespace /tmp checkout HEAD -- AGENTS.md",
  "git --super-prefix /tmp checkout HEAD -- AGENTS.md",
  "git --super-prefix=/tmp checkout HEAD -- AGENTS.md",
  "GIT_COMMON_DIR=/tmp git checkout HEAD -- AGENTS.md",
  "GIT_NAMESPACE=/tmp git checkout HEAD -- AGENTS.md",
  "GIT_PREFIX=/tmp git checkout HEAD -- AGENTS.md",
  "GIT_CEILING_DIRECTORIES=/tmp git checkout HEAD -- AGENTS.md",
];
for (const command of [
  "git reset --soft $MODE HEAD",
  "git clean $FLAGS",
  "export GIT=git; $GIT $CMD -- .",
  "export GIT=git; $GIT $CMD HEAD -- .",
  "eval $CMD",
  "bash -c $CMD",
]) {
  check(
    discardsUncommittedWork(command) !== undefined,
    `predicate refuses dynamic restore arguments — ${command}`,
  );
}

const cleanEnv = {
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  PI_ENSEMBLE_TRUST_MODE: undefined,
  PI_ENSEMBLE_SANDBOX_MODE: undefined,
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_ALLOW_DESTRUCTIVE_GIT: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_WRITE_FENCE: undefined,
  PI_ENSEMBLE_CHILD_TMP: undefined,
  PI_ENSEMBLE_PERM_SOCKET: undefined,
};

await withEnv({ ...cleanEnv, PI_ENSEMBLE_TRUST_MODE: "1" }, async () => {
  const { fake, handlers } = fakePi();
  registerChildGuards(fake);
  for (const command of refused)
    check((await call(handlers, command))?.block === true, `trust hook refuses ${command}`);
  check(
    (await call(handlers, "git checkout HEAD -- AGENTS.md")) === undefined,
    "trust hook allows one named-file checkout",
  );
  check(
    (await call(handlers, "git restore --source=HEAD -- AGENTS.md")) === undefined,
    "trust hook allows one named-file restore",
  );
  check(
    (await call(handlers, "git --literal-pathspecs checkout HEAD -- AGENTS.md")) === undefined,
    "trust hook allows the literal-pathspec form of one named-file checkout",
  );
  check(
    (await call(handlers, "git clean -nd -- AGENTS.md")) === undefined,
    "trust hook allows a dry-run clean",
  );
  check(
    (await call(handlers, "git checkout HEAD -- .", true))?.block === true,
    "trust hook refuses the same restore through a codemode-nested bash call",
  );
  check(
    (await call(handlers, "git checkout HEAD -- AGENTS.md", true)) === undefined,
    "trust hook allows one named-file restore through codemode",
  );
});

await withEnv({ ...cleanEnv, PI_ENSEMBLE_SUBAGENT_MODE: "1" }, async () => {
  const { fake, handlers } = fakePi();
  registerSubagentGuard(fake);
  for (const command of refused)
    check((await call(handlers, command))?.block === true, `strict hook refuses ${command}`);
  check(
    (await call(handlers, "oo git checkout HEAD -- AGENTS.md")) === undefined,
    "strict hook allows one named-file checkout through the allowed git wrapper",
  );
  check(
    (await call(handlers, "oo git restore --source=HEAD -- AGENTS.md")) === undefined,
    "strict hook allows one named-file restore through the allowed git wrapper",
  );
  check(
    (await call(handlers, "git checkout HEAD -- .", true))?.block === true,
    "strict hook refuses the same restore through a codemode-nested bash call",
  );
});

console.log(`\nexit ${exit}`);
process.exit(exit);

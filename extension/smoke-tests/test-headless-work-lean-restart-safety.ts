#!/usr/bin/env bun
/** Restart must preserve the refused-tree and unreadable-record safety gates. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import type { VerbContext } from "../src/headless/verb.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { runLean } from "../src/lean/engine.ts";
import { restartSupersedes } from "../src/lean/restart.ts";
import { resetWorktreeToBase } from "../src/lean/specify-reset.ts";
import { type LeanState, leanStateFile, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { ensureGitIdentity, gitIn } from "./lib/git-worktree-fixture.ts";
import { fakeRun } from "./lib/work-lean-verb-fixture.ts";

const { assert, state } = makeAssert();
ensureGitIdentity();
const oldForge = process.env.PI_ENSEMBLE_FORGE;
process.env.PI_ENSEMBLE_FORGE = "none";

function root(): string {
  return mkdtempSync(path.join(tmpdir(), "lean-restart-safety-"));
}
function ctx(repoRoot: string): VerbContext {
  return { repoRoot, host: { sendUserMessage: () => {} } as never };
}
function remove(repoRoot: string): void {
  rmSync(repoRoot, { recursive: true, force: true });
}
function outcome() {
  return {
    summary: "work-lean #7: handed-back",
    result: fakeRun({ state: "handed-back", code: 10, steps: [] }),
  };
}
function gitRepo(): { repo: string; base: string; worktree: string } {
  const repo = root();
  gitIn(repo, ["init", "-q"]);
  writeFileSync(path.join(repo, "tracked.txt"), "base\n");
  gitIn(repo, ["add", "tracked.txt"]);
  gitIn(repo, ["commit", "-m", "base"]);
  const base = gitIn(repo, ["rev-parse", "HEAD"]);
  const worktree = path.join(repo, ".worktrees", "lean-7");
  gitIn(repo, ["worktree", "add", "-b", "feature/issue-7-thing", worktree, base]);
  return { repo, base, worktree };
}
function saveRefusal(repo: string, base: string): void {
  const result = fakeRun({ state: "not-ready", code: 11, steps: [] });
  result.run.baseSha = base;
  saveRun(repo, result.run);
}
async function refusedRestart(repo: string): Promise<void> {
  let ran = false;
  const out = await runWorkLeanVerb(["7", "--restart"], ctx(repo), async () => {
    ran = true;
    return outcome();
  });
  assert(out.exitCode === 40 && !ran, `a refused restart does not start the replacement run (${out.exitCode})`);
  assert(existsSync(leanStateFile(repo, 7)), "a refused restart preserves the old state record");
}

// A changed refusal is stale, but a dirty leftover must still refuse before
// the record that makes the safety check possible is discarded.
{
  const { repo, base, worktree } = gitRepo();
  saveRefusal(repo, base);
  const dirty = path.join(worktree, "dirty.txt");
  writeFileSync(dirty, "keep me\n");
  await refusedRestart(repo);
  assert(existsSync(dirty), "a dirty leftover worktree is not reset or removed by restart");
  remove(repo);
}

// Every restart, including a retired record the current loader refuses, must
// inspect the old tree before a fresh run can reset it.
for (const retired of [true, false]) {
  const { repo, base, worktree } = gitRepo();
  const dirty = path.join(worktree, "dirty.txt");
  writeFileSync(dirty, "keep me\n");
  const old = fakeRun({ state: "handed-back", code: 10, steps: [] }).run;
  old.baseSha = base;
  old.branch = "feature/issue-7-thing";
  if (retired) old.state = "specify" as LeanState;
  saveRun(repo, old);
  const out = await runWorkLeanVerb(
    ["7", "--restart"],
    ctx(repo),
    async (repoRoot, issue) => {
      const result = await runLean({
        repoRoot,
        issue,
        handlers: {
          ready: async () => ({ kind: "ok" }),
          direct: async () => {
            await resetWorktreeToBase(execp, worktree, base, "feature/issue-7-thing", undefined, true);
            return { kind: "fell-through" };
          },
        },
        seed: { version: "proof", baseSha: base, branch: "feature/issue-7-thing" },
        isStale: async (run) => restartSupersedes(run, true),
      });
      return { summary: `work-lean #${issue}: ${result.state}`, result };
    },
  );
  assert(
    out.exitCode === 40 && existsSync(dirty),
    `${retired ? "a retired" : "a terminal"} record must not reset a dirty leftover worktree (exit ${out.exitCode})`,
  );
  assert(existsSync(leanStateFile(repo, 7)), "a refused restart preserves the old state record");
  remove(repo);
}

// The branch check runs before the worktree check for an unpushed commit.
{
  const { repo, base, worktree } = gitRepo();
  saveRefusal(repo, base);
  gitIn(worktree, ["commit", "--allow-empty", "-m", "unpushed"]);
  const head = gitIn(worktree, ["rev-parse", "HEAD"]);
  await refusedRestart(repo);
  assert(gitIn(worktree, ["rev-parse", "HEAD"]) === head, "an unpushed leftover commit is preserved");
  remove(repo);
}

// EISDIR is a read failure, not a malformed record that restart may discard.
// The symlink itself is removable, so this also proves nothing was unlinked.
{
  const repo = root();
  const target = path.join(repo, "state-target");
  mkdirSync(target);
  const file = leanStateFile(repo, 7);
  mkdirSync(path.dirname(file), { recursive: true });
  symlinkSync(target, file, "dir");
  let ran = false;
  const out = await runWorkLeanVerb(["7", "--restart"], ctx(repo), async () => {
    ran = true;
    return outcome();
  });
  assert(out.exitCode === 30 && !ran, "an unreadable state record is a crash, not a clean restart");
  assert(existsSync(file) && readlinkSync(file) === target, "an unreadable state path is left untouched");
  remove(repo);
}

if (oldForge === undefined) delete process.env.PI_ENSEMBLE_FORGE;
else process.env.PI_ENSEMBLE_FORGE = oldForge;
process.exit(state.exit);

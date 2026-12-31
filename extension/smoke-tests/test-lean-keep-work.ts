#!/usr/bin/env bun
/** Real-Git checks for recovering saved work without discarding a cut finisher's edits. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import {
  closeVisit,
  lostWork,
  openVisit,
  restoreWork,
  saveInterrupted,
  saveWork,
} from "../src/lean/keep-work.ts";
import type { ExecFn } from "../src/worktree.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();
const env = () => ({
  ...gitTestEnv(),
  GIT_AUTHOR_NAME: "lean-keep-test",
  GIT_AUTHOR_EMAIL: "lean-keep-test@invalid",
  GIT_COMMITTER_NAME: "lean-keep-test",
  GIT_COMMITTER_EMAIL: "lean-keep-test@invalid",
});
const exec = ((cmd: string, opts?: Parameters<ExecFn>[1]) =>
  execp(cmd, { ...opts, env: { ...env(), ...(opts?.env ?? {}) } })) as ExecFn;

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: env() });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  return (result.stdout ?? "").trim();
}

function put(root: string, rel: string, text: string): void {
  const target = path.join(root, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

async function saved(
  issue: number,
  writes: Record<string, string>,
): Promise<{ root: string; base: string; dispose: () => void }> {
  const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
  const root = repo.repoRoot;
  const base = git(root, "rev-parse", "HEAD");
  for (const [rel, text] of Object.entries(writes)) put(root, rel, text);
  await openVisit(exec, root, issue, base);
  await saveWork(exec, root, issue, base);
  return { root, base, dispose: () => repo.dispose() };
}

{
  const issue = 3123;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/keep.ts": "export const keep = 1;\n",
    "coverage.xml": "stray\n",
  });
  try {
    git(root, "stash", "-u");
    put(root, "src/keep.ts", "export const keep = 2;\n");
    assert(await lostWork(exec, root, issue, base), "a missing saved path is lost");
    assert(
      await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true),
      "the saved tree is restored",
    );
    assert(git(root, "show", ":src/a.ts") === "export const a = 2;", "the tracked edit returns");
    assert(
      git(root, "show", ":src/keep.ts") === "export const keep = 2;",
      "the finisher's new-file edit is kept",
    );
    await saveInterrupted(exec, root, issue, base);
    await closeVisit(exec, root, issue);
    assert(
      git(root, "for-each-ref", `refs/pi-rukas/lean-keep/lean-${issue}`) === "",
      "the visit closes and drops its saved ref",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3124;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/keep.ts": "export const keep = 1;\n",
  });
  try {
    git(root, "stash", "-u");
    git(root, "rm", "-q", "src/a.ts");
    assert(await lostWork(exec, root, issue, base), "another saved path is missing");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(git(root, "show", ":src/keep.ts") === "export const keep = 1;", "the other path returns");
    assert(git(root, "ls-files", "src/a.ts") === "", "the finisher's deletion is kept");
  } finally {
    dispose();
  }
}

{
  const issue = 3125;
  const { root, base, dispose } = await saved(issue, { "src/keep.ts": "export const keep = 1;\n" });
  try {
    git(root, "stash", "-u");
    put(root, "coverage.xml", "finisher\n");
    assert(await lostWork(exec, root, issue, base), "the source is missing");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(git(root, "show", ":src/keep.ts") === "export const keep = 1;", "the source returns");
    assert(!existsSync(path.join(root, "coverage.xml")), "an unrelated stray file is not restored");
  } finally {
    dispose();
  }
}

{
  const issue = 3126;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/keep.ts": "export const keep = 1;\n",
  });
  try {
    git(root, "stash", "-u");
    put(root, "src/keep.ts", "export const keep = 2;\n");
    assert(await lostWork(exec, root, issue, base), "re-entry sees a missing saved path");
    await saveInterrupted(exec, root, issue, base);
    git(root, "reset", "--hard", base);
    git(root, "clean", "-fdq");
    assert(
      await restoreWork(exec, root, issue, base, `lean/issue-${issue}`),
      "re-entry restores the merged saved tree",
    );
    assert(git(root, "show", ":src/a.ts") === "export const a = 2;", "the missing path returns");
    assert(
      git(root, "show", ":src/keep.ts") === "export const keep = 2;",
      "the further edit survives the re-entry reset",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3127;
  const { root, base, dispose } = await saved(issue, { "src/keep.ts": "export const keep = 1;\n" });
  try {
    git(root, "stash", "-u");
    put(root, "coverage.xml", "finisher\n");
    const ref = `refs/pi-rukas/lean-keep/lean-${issue}`;
    const failingExec: ExecFn = (cmd, opts) => {
      const argv = opts?.argv ?? [];
      if (cmd === "git" && argv.includes("diff") && argv.includes(base) && argv.includes(ref))
        throw new Error("saved diff unavailable");
      return exec(cmd, opts);
    };
    let error: unknown;
    try {
      await restoreWork(failingExec, root, issue, base, `lean/issue-${issue}`, true);
    } catch (err) {
      error = err;
    }
    assert(error instanceof Error, "an unreadable saved diff aborts restoration");
    assert(existsSync(path.join(root, "coverage.xml")), "the abort happens before the reset");
  } finally {
    dispose();
  }
}

console.log(failures() === 0 ? "✓ test-lean-keep-work" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);

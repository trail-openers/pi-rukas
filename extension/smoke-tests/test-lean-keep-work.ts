#!/usr/bin/env bun
/** Real-git checks for the saved-work loss decision made by `lean/keep-work`. */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { normaliseBuild } from "../src/lean/build-normalise.ts";
import { lostWork, openVisit, restoreWork, saveWork } from "../src/lean/keep-work.ts";
import type { ExecFn } from "../src/worktree.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { gitExec } from "./lib/lean-direct-git.ts";

const env = {
  ...gitTestEnv(),
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};
const exec = ((cmd: string, opts?: Record<string, unknown>) => gitExec(cmd, opts ?? {})) as ExecFn;
let failures = 0;
const assert = (condition: boolean, message: string): void => {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    failures++;
  }
};
const git = (cwd: string, ...args: string[]): string => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  return (result.stdout ?? "").trim();
};
const put = (root: string, rel: string, text: string): void => {
  const target = path.join(root, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
};
const fixture = (): { root: string; base: string } => {
  const root = mkdtempSync(path.join(tmpdir(), "lean-keep-work-"));
  git(root, "init", "-q", "-b", "main");
  put(root, "src/retry.ts", "export const retry = () => 0;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return { root, base: git(root, "rev-parse", "HEAD") };
};

{
  const { root, base } = fixture();
  const issue = 3123;
  try {
    const edited = "export const retry = () => 1;\n";
    put(root, "src/retry.ts", edited);
    put(root, "coverage.xml", "<first/>\n");
    await openVisit(exec, root, issue, base);
    await saveWork(exec, root, issue, base);
    git(root, "stash", "-u");
    put(root, "coverage.xml", "<finisher/>\n");
    const lost = await lostWork(exec, root, issue, base);
    assert(lost, "a recreated stray does not hide the saved source change");
    if (lost) {
      await restoreWork(exec, root, issue, base, `lean/issue-${issue}`);
      assert(
        git(root, "show", ":src/retry.ts") === edited.trimEnd(),
        "restoring the saved work puts the source change back",
      );
      const folded = await normaliseBuild({
        exec,
        wt: root,
        repoRoot: root,
        branch: `lean/issue-${issue}`,
        headBefore: base,
        frozen: {},
        attempt: 1,
        issue,
      });
      assert(
        folded.files.includes("src/retry.ts") &&
          git(root, "show", "HEAD:src/retry.ts") === edited.trimEnd(),
        "the fold ships the first child's source change",
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const { root, base } = fixture();
  const issue = 3124;
  try {
    put(root, "src/retry.ts", "export const retry = () => 1;\n");
    await openVisit(exec, root, issue, base);
    await saveWork(exec, root, issue, base);
    const finisher = "export const retry = () => 2; // finisher\n";
    git(root, "stash", "-u");
    put(root, "src/retry.ts", finisher);
    const lost = await lostWork(exec, root, issue, base);
    assert(!lost, "a finisher's further edit to the saved file is surviving work");
    if (lost) await restoreWork(exec, root, issue, base, `lean/issue-${issue}`);
    assert(
      readFileSync(path.join(root, "src/retry.ts"), "utf8") === finisher,
      "the finisher's edit is not rolled back",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const { root, base } = fixture();
  const issue = 3125;
  try {
    put(root, "src/new.ts", "export const added = () => 1;\n");
    await openVisit(exec, root, issue, base);
    await saveWork(exec, root, issue, base);
    const finisher = "export const added = () => 2; // finisher\n";
    git(root, "stash", "-u");
    put(root, "src/new.ts", finisher);
    const lost = await lostWork(exec, root, issue, base);
    assert(!lost, "a further edit to a stashed saved new file is surviving work");
    if (lost) await restoreWork(exec, root, issue, base, `lean/issue-${issue}`);
    assert(
      readFileSync(path.join(root, "src/new.ts"), "utf8") === finisher,
      "the stashed new file's further edit is not rolled back",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

{
  const { root, base } = fixture();
  const issue = 3126;
  try {
    put(root, "src/new.ts", "export const added = () => 1;\n");
    put(root, "coverage.xml", "<first/>\n");
    await openVisit(exec, root, issue, base);
    await saveWork(exec, root, issue, base);
    git(root, "stash", "-u");
    put(root, "coverage.xml", "<finisher/>\n");
    assert(
      (await lostWork(exec, root, issue, base)) === true,
      "a recreated stray does not hide a newly added source file either",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

process.exit(failures === 0 ? 0 : 1);

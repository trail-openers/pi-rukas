import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  closeScratchTree,
  git as mergeGit,
  makeMergedTree,
  openScratchTree,
} from "../src/merge-check/merge.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

gitTestEnv();
const env = gitTestEnv();
const repo = trackedTempDir("merge-check-merge-test-");
function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" }).trim();
}
function put(file: string, text: string): void {
  const at = path.join(repo, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, text);
}
function commit(message: string): void {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "-m",
    message,
  ]);
}

git(repo, ["init", "-q", "-b", "main"]);
put("conflict.txt", "base\n");
put("base.txt", "base\n");
commit("base");
git(repo, ["checkout", "-q", "-b", "feature"]);
put("feature.txt", "feature\n");
put("tab\tname.txt", "tab\n");
commit("feature");
git(repo, ["checkout", "-q", "main"]);
put("main.txt", "main\n");
commit("main");
const callerHead = git(repo, ["rev-parse", "HEAD"]);
const merged = await makeMergedTree({ repoRoot: repo, base: "main", head: "feature", ticket: "" });
assert(merged.fact.state === "ok", `clean refs merge (${merged.fact.why})`);
assert(merged.tree !== undefined, "a clean merge returns its tree");
if (merged.tree !== undefined) {
  assert(merged.tree.changed.includes("feature.txt"), "changed paths are relative to the base");
  assert(merged.tree.changed.includes("tab\tname.txt"), "changed paths preserve literal names");
  assert(
    git(merged.tree.scratchRepo, ["rev-parse", "HEAD"]) === merged.tree.mergedSha,
    "scratch HEAD is the merged commit",
  );
  assert(
    existsSync(path.join(merged.tree.scratchRepo, ".git", "objects", "info", "alternates")),
    "the merge clone shares the caller's objects",
  );
  let timeout: number | undefined;
  await mergeGit(repo, ["status"], async (_cmd, opts) => {
    timeout = opts?.timeout;
    return { stdout: "", stderr: "" };
  });
  assert(timeout === 600_000, "merge git operations have a ten-minute bound");
  const parents = git(merged.tree.scratchRepo, ["show", "-s", "--format=%P", "HEAD"]).split(" ");
  assert(
    parents.length === 2 &&
      parents.includes(merged.tree.baseSha) &&
      parents.includes(merged.tree.headSha),
    "merged commit has both parents",
  );
  const own = await openScratchTree(merged.tree, "independent", merged.tree.mergedSha, repo);
  assert(own.scratchRepo !== merged.tree.scratchRepo, "later facts open independent clones");
  assert(
    git(own.scratchRepo, ["rev-parse", "HEAD"]) === merged.tree.mergedSha,
    "independent clone is at the merged commit",
  );
  let hasOrigin = false;
  try {
    git(own.scratchRepo, ["config", "--local", "--get", "remote.origin.url"]);
    hasOrigin = true;
  } catch {
    // The shared lean opener removed the clone's local origin.
  }
  assert(!hasOrigin, "later scratch clones have no local origin remote");
  closeScratchTree(own);
  closeScratchTree(merged.tree);
}
assert(git(repo, ["rev-parse", "HEAD"]) === callerHead, "the caller worktree is unchanged");

git(repo, ["checkout", "-q", "feature"]);
put("conflict.txt", "feature\n");
commit("feature conflict");
git(repo, ["checkout", "-q", "main"]);
put("conflict.txt", "main\n");
commit("main conflict");
const conflict = await makeMergedTree({
  repoRoot: repo,
  base: "main",
  head: "feature",
  ticket: "",
});
assert(
  conflict.fact.state === "failed" && conflict.tree === undefined,
  "a conflict is a failed merge fact",
);
process.exit(exit);

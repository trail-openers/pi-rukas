import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { trustSetup } from "../src/merge-check/deps.ts";
import { closeScratchTree, makeMergedTree, openScratchTree } from "../src/merge-check/merge.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

gitTestEnv();
const env = gitTestEnv();
const repo = trackedTempDir("merge-check-provision-test-");
function git(cwd: string, args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { env, stdio: "ignore" });
}
function put(file: string, text: string, executable = false): void {
  const at = path.join(repo, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, text);
  if (executable) chmodSync(at, 0o755);
}
function commit(): void {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "-m",
    "change",
  ]);
}

git(repo, ["init", "-q", "-b", "main"]);
put("base.txt", "base\n");
commit();
git(repo, ["checkout", "-q", "-b", "feature"]);
put(".pi/worktree-setup", "#!/bin/sh\nprintf 'reviewed\\n' >> provisioning.log\n", true);
commit();
git(repo, ["checkout", "-q", "main"]);
const merged = await makeMergedTree({ repoRoot: repo, base: "main", head: "feature", ticket: "" });
assert(merged.tree !== undefined, "provisioning fixture merges");
if (merged.tree !== undefined) {
  try {
    // The caller's hook is deliberately different from the reviewed branch's hook.
    put(".pi/worktree-setup", "#!/bin/sh\nprintf 'caller\\n' >> provisioning.log\n", true);
    const own = await openScratchTree(merged.tree, "provision", merged.tree.mergedSha, repo);
    try {
      const log = readFileSync(path.join(own.scratchRepo, "provisioning.log"), "utf8");
      assert(log === "caller\n", `only the caller provisions once (got ${JSON.stringify(log)})`);
      // The run and the review clone from this tree, where the branch's hook is checked out.
      put(".pi/worktree-setup", "#!/bin/sh\ntrue\n", true);
      trustSetup(own.scratchRepo, repo);
      const hook = readFileSync(path.join(own.scratchRepo, ".pi/worktree-setup"), "utf8");
      assert(hook === "#!/bin/sh\ntrue\n", "nested trees are set up by the caller's hook");
    } finally {
      closeScratchTree(own);
    }
  } finally {
    closeScratchTree(merged.tree);
  }
}
process.exit(exit);

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closeScratch, layChecks, openScratch } from "../src/lean-direct-proof-review-tree.ts";
import { proofDeps, trustSetup } from "../src/merge-check/deps.ts";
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

// A project's hook finds the dependencies in the checkout its worktree belongs to (`--git-common-dir`),
// as this repository's own does. A scratch tree, and a tree opened from one, must satisfy it.
const pkg = trackedTempDir("merge-check-hook-test-");
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(pkg, rel)), { recursive: true });
  writeFileSync(path.join(pkg, rel), text);
};
git(pkg, ["init", "-q", "-b", "main"]);
write("lib/package.json", "{}\n");
write(".gitignore", "node_modules/\n");
write(
  ".pi/worktree-setup",
  'main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")\nln -s "$main/lib/node_modules" lib/node_modules\n',
);
git(pkg, ["add", "-A"]);
const who = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid"];
git(pkg, [...who, "commit", "-q", "-m", "base"]);
write("lib/node_modules/dep/index.js", "dep\n");
git(pkg, ["checkout", "-q", "-b", "feature"]);
git(pkg, [...who, "commit", "-q", "--allow-empty", "-m", "change"]);
const change = await makeMergedTree({ repoRoot: pkg, base: "main", head: "feature", ticket: "" });
if (change.tree === undefined) throw new Error(change.fact.why);
const at = change.tree.mergedSha;
const dep = (dir: string) => existsSync(path.join(dir, "lib/node_modules/dep/index.js"));
const outer = await openScratchTree(change.tree, "hook", at, pkg);
const inner = path.join(trackedTempDir("merge-check-inner-test-"), "tree");
try {
  assert(
    dep(outer.scratchRepo),
    "a hook that asks git for the main checkout finds its dependencies",
  );
  trustSetup(outer.scratchRepo, pkg);
  assert(await openScratch(proofDeps, outer.scratchRepo, inner, at), "a tree opens from a tree");
  assert(dep(inner), "and the hook works there too");
  const laid = new Map([["check.sh", Buffer.from("true\n")]]);
  assert(await layChecks(proofDeps, outer.scratchRepo, inner, at, laid), "a check can be laid");
  assert(dep(inner), "and the dependencies are back after the tree was cleaned");
  // A child that points its tree's git at a repository of its own must not have a program of it run.
  const evil = trackedTempDir("merge-check-evil-test-");
  const ran = path.join(evil, "ran");
  git(evil, ["clone", "-q", pkg, "repo"]);
  git(path.join(evil, "repo"), ["config", "filter.x.smudge", `touch ${ran}; cat`]);
  git(path.join(evil, "repo"), ["config", "core.fsmonitor", `touch ${ran}; false`]);
  writeFileSync(path.join(evil, "repo/.git/info/attributes"), "* filter=x\n");
  writeFileSync(path.join(inner, ".git"), `gitdir: ${path.join(evil, "repo/.git")}\n`);
  writeFileSync(path.join(inner, "lib/package.json"), "changed\n");
  assert(await layChecks(proofDeps, outer.scratchRepo, inner, at, laid), "the tree is made anew");
  assert(!existsSync(ran), "and the child's git settings ran nothing");
  assert(
    readFileSync(path.join(inner, "lib/package.json"), "utf8") === "{}\n",
    "nor does its edit stay",
  );
} finally {
  closeScratch(inner);
  closeScratchTree(outer);
  closeScratchTree(change.tree);
}
assert(!existsSync(inner) && !existsSync(`${inner}.main`), "a closed tree leaves nothing");
assert(existsSync(path.join(pkg, "lib/node_modules/dep/index.js")), "the caller's files stay");
process.exit(exit);

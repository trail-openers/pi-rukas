/** A changed path whose diff cannot be read is never taken for a clean one. */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closeScratchTree, makeMergedTree } from "../src/merge-check/merge.ts";
import { personFact } from "../src/merge-check/person.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

gitTestEnv();
const env = gitTestEnv();

function put(repo: string, file: string, text: string): void {
  const at = path.join(repo, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, text);
}
function git(repo: string, args: string[]): void {
  execFileSync("git", ["-C", repo, ...args], { env, stdio: "ignore" });
}
function commit(repo: string): void {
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

{
  const repo = trackedTempDir("merge-check-person-unreadable-test-");
  git(repo, ["init", "-q", "-b", "main"]);
  put(repo, "src/app.ts", "export const value = 1;\n");
  commit(repo);
  git(repo, ["checkout", "-q", "-b", "feature"]);
  put(repo, "src/app.ts", "DROP TABLE users;\n");
  commit(repo);
  const merged = await makeMergedTree({
    repoRoot: repo,
    base: "main",
    head: "feature",
    ticket: "",
  });
  assert(merged.tree !== undefined, "unreadable-diff fixture merges");
  if (merged.tree !== undefined) {
    const wrapperDir = trackedTempDir("merge-check-person-git-wrapper-");
    const wrapper = path.join(wrapperDir, "git");
    writeFileSync(
      wrapper,
      `#!/bin/sh
seen_diff=0
after_separator=0
for arg in "$@"; do
  if [ "$after_separator" = 1 ]; then exit 1; fi
  if [ "$arg" = diff ]; then seen_diff=1; fi
  if [ "$arg" = -- ] && [ "$seen_diff" = 1 ]; then after_separator=1; fi
done
exec /usr/bin/git "$@"
`,
    );
    chmodSync(wrapper, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${wrapperDir}:${oldPath ?? ""}`;
    try {
      const fact = await personFact(merged.tree);
      assert(
        fact.state === "unavailable",
        `a path whose diff fails makes person unavailable (got ${fact.state})`,
      );
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      closeScratchTree(merged.tree);
    }
  }
}
process.exit(exit);

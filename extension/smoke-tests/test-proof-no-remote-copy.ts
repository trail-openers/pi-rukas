import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { gitStateLine } from "../src/git-state.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitTestEnv(), stdio: "pipe" });

const bare = trackedTempDir("proof-no-remote-bare-");
git(bare, "init", "-q", "--bare");
const dir = trackedTempDir("proof-no-remote-");
git(dir, "init", "-q");
git(dir, "remote", "add", "origin", bare);
git(dir, "branch", "-M", "feature/no-remote-copy");
git(dir, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");

const line = await gitStateLine(dir);
assert(
  line.includes("no upstream, 1 commit(s) not on any remote"),
  `a branch with no remote copy must retain the legacy remote count (got: ${line})`,
);

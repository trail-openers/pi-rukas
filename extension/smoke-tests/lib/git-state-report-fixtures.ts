import { execFileSync } from "node:child_process";
import { gitTestEnv, trackedTempDir } from "./git-test-env.ts";

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitTestEnv(), stdio: "pipe" });

export const PREFIX = "git state (at report time):";

export function mkRepo(withCommit = true): string {
  const dir = trackedTempDir("git-state-");
  git(dir, "init", "-q");
  if (withCommit) {
    git(
      dir,
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "init",
    );
  }
  return dir;
}

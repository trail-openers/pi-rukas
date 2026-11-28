/**
 * lib/lean-direct-git — the git every #2676 fixture runs under, in one place.
 *
 * A case of #2676 is a real repo with real worktrees whose git the harness writes to, and the child
 * processes it spawns inherit this process's environment. That combination needs two things fixed
 * once, here, rather than at each call site:
 *
 *   - the isolated git VIEW (`gitTestEnv`): no global config, no credential helper, no user hooks,
 *     so a fixture cannot be changed by what the machine running it has installed;
 *   - the harness's git IDENTITY: the fold and the publish step commit through the step's own
 *     executor, and `git commit` refuses for want of a committer without one.
 *
 * Every git spawn in this fixture family takes its env from {@link onGitEnv} or {@link gitExec}, and
 * the CI scanner (`test-verify-loop-git-env.ts`) refuses one that does not.
 */
import { spawnSync } from "node:child_process";
import { execp } from "../../src/exec.ts";
import { gitTestEnv } from "./git-test-env.ts";

/**
 * The env a harness-side git call runs under: the isolated view, plus the identity that lets the
 * fold's own `git commit` (run through the step's executor) succeed in a child of this process.
 */
export function onGitEnv(): Record<string, string> {
  return {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "lean-direct-test",
    GIT_AUTHOR_EMAIL: "lean-direct-test@invalid",
    GIT_COMMITTER_NAME: "lean-direct-test",
    GIT_COMMITTER_EMAIL: "lean-direct-test@invalid",
  };
}

/**
 * `git <args>` in `dir` under the harness's isolated view, throwing on failure. The one git spawner
 * the fixtures use: the alternative was a second copy per call site, and each copy is a place where
 * an env scrub can be missing.
 */
export function spawnGit(
  dir: string,
  ...args: (string | { env?: Record<string, string> })[]
): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: onGitEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/**
 * `execp` for a step's executor: a git call gets the harness's isolated view and identity merged
 * over whatever the caller passed, and a project command goes out untouched. A step's own commands
 * are the ones under test, so only git is rewritten here.
 */
export function gitExec(cmd: string, opts: Record<string, unknown> = {}): Promise<unknown> {
  return execp(cmd, {
    ...opts,
    ...(cmd === "git" ? { env: { ...onGitEnv(), ...((opts.env as object) ?? {}) } } : {}),
  });
}

/** Every path the worktree's branch holds, one per line — what the fold left on the tree. */
export async function listTree(wt: string): Promise<string[]> {
  const r = await gitExec("git", {
    argv: ["ls-tree", "-r", "--name-only", "HEAD"],
    cwd: wt,
    timeout: 30_000,
  });
  return (((r as { stdout?: string })?.stdout ?? "").split("\n")).filter((l) => l !== "");
}

/** The full commit the worktree's branch holds. */
export async function headOf(wt: string): Promise<string> {
  const r = await gitExec("git", { argv: ["rev-parse", "HEAD"], cwd: wt, timeout: 30_000 });
  return ((r as { stdout?: string })?.stdout ?? "").trim();
}

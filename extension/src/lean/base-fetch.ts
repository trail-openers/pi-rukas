/**
 * lean/base-fetch — the network git calls the lean base resolution makes.
 *
 * A remote-tracking ref is only as fresh as the fetch behind it, so a lean run that means to base on the
 * REMOTE tip of the default branch has to fetch it first. This file asks the remote and nothing else:
 * `lean/io.ts` decides what to do with the answer.
 *
 * It is its own module rather than functions beside their caller because the enumeration gate
 * (`smoke-tests/test-driver-network-git-env.ts`) identifies a network git call site by file BASENAME and
 * pins its call count: a row for `io.ts` would name every future `io.ts` in `src/`, and the gate's whole
 * value is that a call which skips the wrapper cannot be filed under a row that is not its own.
 */
import { execp } from "../exec.ts";
import { type NetExec, runNetGit } from "../work-driver-net-git.ts";

/** The executor the wrapper runs on: `execp` honours `killGroup` and the argv form, which is what lets the
 * wrapper's bound kill a wedged git. An executor built from node's promisified `exec` would ignore both. */
const exec: NetExec = (cmd: string, opts?: Parameters<NetExec>[1]) => execp(cmd, opts ?? {});

/**
 * One `git fetch origin <name>` on the driver's network-git seam: bounded, non-interactive, killed as a
 * process group.
 *
 * The refspec is written `+refs/heads/<name>:refs/remotes/origin/<name>` — the mapping git keeps for
 * `origin/<name>` under the default `fetch` refspec — because a bare branch name would land the fetched commit
 * in `FETCH_HEAD` and leave the very ref the caller then reads, `origin/<name>`, stale.
 */
export async function fetchMainlineRef(repoRoot: string, name: string): Promise<void> {
  await runNetGit(exec, "git", {
    cwd: repoRoot,
    argv: ["fetch", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`],
    maxBuffer: 64 * 1024,
  });
}

/**
 * One `git ls-remote --heads origin <name>`: the heads the remote actually holds under that name.
 *
 * The one read that separates "this remote has no such branch" (an ordinary refusal the operator can act on)
 * from "this remote would not answer" (the fetch fault), which is why the caller asks it only after a refused
 * fetch. Same wrapper, same bound, same non-interactive env as the fetch above.
 */
export async function fetchRefHeads(
  repoRoot: string,
  name: string,
): Promise<{ stdout: string; stderr?: string }> {
  return runNetGit(exec, "git", {
    cwd: repoRoot,
    argv: ["ls-remote", "--heads", "origin", name],
    maxBuffer: 64 * 1024,
  });
}

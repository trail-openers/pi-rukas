/**
 * lean/base-fetch — the one network git call the lean base resolution makes.
 *
 * A remote-tracking ref is only as fresh as the fetch behind it, so a lean run that means to base on the
 * REMOTE tip of the default branch has to fetch it first. This is that fetch and nothing else: `lean/io.ts`
 * decides what to do with the result, and this file only asks the remote.
 *
 * It is its own module rather than a function beside its caller because the enumeration gate
 * (`smoke-tests/test-driver-network-git-env.ts`) identifies a network git call site by file BASENAME and
 * pins its call count: a row for `io.ts` would name every future `io.ts` in `src/`, and the gate's whole
 * value is that a call which skips the wrapper cannot be filed under a row that is not its own.
 */
import { execp } from "../exec.ts";
import { type NetExec, runNetGit } from "../work-driver-net-git.ts";

/**
 * One `git fetch origin <name>` on the driver's network-git seam: bounded, non-interactive, killed as a
 * process group.
 *
 * `execp` is the executor: it honours `killGroup` and the argv form, which is what lets the wrapper's bound
 * kill a wedged fetch. An executor built from node's promisified `exec` would ignore both.
 *
 * The refspec is written `+refs/heads/<name>:refs/remotes/origin/<name>` — the mapping git keeps for
 * `origin/<name>` under the default `fetch` refspec — because a bare branch name would land the fetched commit
 * in `FETCH_HEAD` and leave the very ref the caller then reads, `origin/<name>`, stale.
 */
export async function fetchMainlineRef(repoRoot: string, name: string): Promise<void> {
  if (process.env.ZZ_DEBUG) console.error("[FETCH]", repoRoot, name);
  await runNetGit((cmd: string, opts?: Parameters<NetExec>[1]) => execp(cmd, opts ?? {}), "git", {
    cwd: repoRoot,
    argv: ["fetch", "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`],
    maxBuffer: 64 * 1024,
  });
}

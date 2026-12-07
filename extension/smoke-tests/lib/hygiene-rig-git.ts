/**
 * lib/hygiene-rig-git.ts — the range rig's OWN git transport, and the one place the rig's OWN
 * bound on a scaffolding call lives (#2875).
 *
 * `rigTransport()` hands through the CALLER's bound and defaults none: a scan read keeps whatever
 * the production reader put on it — the bound the scan rows measure against — while a scaffolding
 * call passes `RIG_GIT_TIMEOUT_MS`, a fixture budget. The rig used to give every one of its own
 * calls the scan's 10 s, and on a loaded runner that bound took down the rig's own cleanup reset.
 *
 * `rigGitCall` wraps one such call. It records `rig <call> failed within <bound> ms in <dir>:
 * <reason>` through the same ✓/✗ recorder every suite in this directory uses, and RETURNS rather
 * than throwing, so the suite's remaining blocks still run and its exit code still comes from its
 * own `process.exit(exit)`. Before, a killed scaffolding call rejected outside any `await`, node
 * ended the process, and a truncated run and a passing run looked the same. The sentence names the
 * call, the bound, the directory and the reason, because "cleanup failed" would leave a reader
 * guessing which of the rig's dozen git calls died.
 *
 * The runner and the bound are arguments — defaulting to real git at `RIG_GIT_TIMEOUT_MS` —
 * because the failure half cannot be shown any other way: a real git finishes inside almost any
 * bound a fixture could hand it, so "it did not complete" needs a runner that does not complete.
 * The rig's own calls take the defaults.
 *
 * Deleting a branch or tag that may be absent is NOT this module's business: those stay
 * `git(...).catch(() => {})` at the call site, because "nothing to delete" is not a red row.
 *
 * Split from `hygiene-range-rig.ts` only so that module stays under the line cap (AGENTS.md §12);
 * the rig re-exports this module's surface, so the suites that import the rig import one thing.
 */

import { execp } from "../../src/exec.ts";
import { PUSH_SCAN_MAX_BUFFER } from "../../src/public-hygiene-scan.ts";
import type { ExecFn } from "../../src/worktree.ts";
import { gitTestEnv } from "./git-test-env.ts";
import { assert } from "./assert-rig.ts";

/** The rig's own bound on a scaffolding git call — a fixture budget, not a product bound. */
export const RIG_GIT_TIMEOUT_MS = 120_000;

const gitEnv = gitTestEnv();
const gitIdentity = (): NodeJS.ProcessEnv =>
  ({
    ...gitEnv,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  }) as NodeJS.ProcessEnv;

/**
 * argv git through the production executor, in `cwd`, at the caller's own bounds.
 *
 * Nothing is defaulted for `timeout`: a default there would re-base every scan read onto the
 * fixture's budget and quietly change what the scan rows measure.
 */
export function rigTransport(cwd: string, maxBuffer = PUSH_SCAN_MAX_BUFFER): ExecFn {
  return (cmd, opts) =>
    execp(cmd, {
      argv: opts?.argv,
      cwd: opts?.cwd ?? cwd,
      timeout: opts?.timeout,
      maxBuffer: opts?.maxBuffer ?? maxBuffer,
      env: gitIdentity(),
    }) as Promise<{ stdout: string }>;
}

/** What a rig call is run through: the same shape the scan's executor has. */
export type RigRunner = (argv: readonly string[], bound: number) => Promise<{ stdout: string }>;

/** The runner the rig uses for its own calls: real git, at the bound the caller names. */
export const rigGitRunner = (cwd: string): RigRunner => (argv, bound) =>
  rigTransport(cwd)("git", { argv: [...argv], timeout: bound });

/**
 * One of the rig's OWN git calls, awaited to a conclusion, and recorded as a named failure when it
 * does not reach one. Returns `""` on failure rather than throwing: the caller is a fixture, and a
 * fixture that threw is a suite that died.
 */
export async function rigGitCall(
  args: readonly string[],
  cwd: string,
  bound: number = RIG_GIT_TIMEOUT_MS,
  run: RigRunner = rigGitRunner(cwd),
): Promise<string> {
  const name = `git ${args.join(" ")}`;
  let out: { stdout: string } | undefined;
  let reason = "";
  try {
    out = await run([...args], bound);
  } catch (err) {
    reason = (err as { message?: string })?.message ?? String(err);
  }
  if (out === undefined) {
    assert(
      false,
      `rig ${name} failed within ${String(bound)} ms in ${cwd}: ${reason.slice(0, 160)}`,
    );
    return "";
  }
  assert(true, `rig ${name} completed within its ${String(bound)} ms bound`);
  // git's trailing newline is part of its answer, not of the caller's expectation, and every one
  // of the rig's callers wants a sha or a ref name: trimming here keeps each call site from
  // remembering to.
  return out.stdout.trim();
}

/**
 * The rig's OWN git in argv-spread form: `rigGit("clean", "-qfd")`, with an optional trailing bag
 * picking the directory and the bound. Every scaffolding call the rig makes goes through it, so a
 * call the machine could not finish is a named row in the suite that made it rather than a process
 * that stopped answering.
 */
export async function rigGit(
  repo: string,
  ...args: [...string[], { cwd?: string; timeout?: number }]
): Promise<string> {
  const last = args[args.length - 1];
  const bag = typeof last === "object" && last !== null;
  const o = (bag ? last : {}) as { cwd?: string; timeout?: number };
  return rigGitCall(
    (bag ? args.slice(0, -1) : args) as string[],
    o.cwd ?? repo,
    o.timeout ?? RIG_GIT_TIMEOUT_MS,
  );
}

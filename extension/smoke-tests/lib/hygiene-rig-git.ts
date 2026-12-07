/**
 * lib/hygiene-rig-git.ts — the hygiene rigs' OWN git calls, and the fence on the ones that write.
 *
 * The range and listing rigs build a throwaway clone and then spend most of their setup on git calls
 * that are not the subject of any row: `init`, `clone`, `config`, `branch`, `clean`, `tag`. Two failure
 * modes made those calls the most dangerous lines in the suite.
 *
 * First, a scaffolding call inherited the SCAN's bound. The scan's ten seconds is the right number for
 * a read whose hang is the finding; a fixture's `git clean -qfd` has no such finding, and a machine that
 * could not finish it in ten seconds reported a fixture as a product failure. These calls now carry the
 * rig's own budget, `RIG_GIT_TIMEOUT_MS`, and the scan's bound stays exactly where the scan rows measure
 * against it — nothing here defaults a scan read onto the fixture's budget.
 *
 * Second, a failed cleanup was an unhandled rejection: `reset()` awaited a call that threw, the
 * rejection escaped the test bodies, and the suite stopped answering. A rig call now runs to a
 * conclusion and records a named failure instead, returning `""` so the fixture can limp on to the
 * point where the missing state actually matters to a row.
 *
 * Third, and the reason this module is load-bearing rather than tidy: `git config` and `git remote`
 * resolve the repository they WRITE by walking up from the cwd. Aimed at a directory whose `git init`
 * failed or was killed, they leave the temp tree and stamp the fixture's identity and synthetic remote
 * URL onto the enclosing repository's `.git/config` — shared, for a worktree, by every worktree of that
 * checkout. Every call here is capped with `GIT_CEILING_DIRECTORIES` so git cannot discover above the
 * directory it was aimed at, and every config-writing call is refused, as a named failure, unless
 * `rev-parse --show-toplevel` proves that directory is the repository the rig built. The two defences
 * are independently necessary; see `hygiene-rig-config.ts` for why neither alone is enough.
 *
 * The pure half — the classifier, the ceiling, the proof — lives in `hygiene-rig-config.ts`.
 */

import { execp } from "../../src/exec.ts";
import { PUSH_SCAN_MAX_BUFFER } from "../../src/public-hygiene-scan.ts";
import type { ExecFn } from "../../src/worktree.ts";
import { assert } from "./assert-rig.ts";
import {
  RIG_GIT_TIMEOUT_MS,
  cappedGitEnv,
  gitIdentity,
  gitToplevelUncapped,
  recordRigRefusal,
  rigWriteGate,
  writesRepoConfig,
} from "./hygiene-rig-config.ts";

export { RIG_GIT_TIMEOUT_MS, writesRepoConfig };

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
      // Capped per call, at the directory that call was aimed at: this transport is also the scan's
      // executor over a clone the suites build themselves, and a ceiling fixed to the rig's own root
      // would make that clone unfindable rather than merely uncapped.
      env: cappedGitEnv(opts?.cwd ?? cwd),
    }) as Promise<{ stdout: string }>;
}

/**
 * One rig git call with git's OWN upward discovery, for a fixture that needs the uncapped behaviour.
 *
 * Only a test of the fence itself has a reason to call this: it is how a row demonstrates that the
 * hazard is real rather than theoretical. Nothing in a rig's scaffolding should reach for it.
 */
export const rigGitUncapped = (dir: string, argv: readonly string[]): Promise<string> =>
  gitToplevelUncapped(dir, argv);

/** What a rig call is run through: the same shape the scan's executor has. */
export type RigRunner = (argv: readonly string[], bound: number) => Promise<{ stdout: string }>;

/** The runner the rig uses for its own calls: real git, at the bound the caller names. */
export const rigGitRunner =
  (cwd: string): RigRunner =>
  (argv, bound) =>
    rigTransport(cwd)("git", { argv: [...argv], timeout: bound });

/**
 * One of the rig's OWN git calls, awaited to a conclusion, and recorded as a named failure when it
 * does not reach one. Returns `""` on failure rather than throwing: the caller is a fixture, and a
 * fixture that threw is a suite that died.
 *
 * A call that WRITES the repository's configuration is refused before it runs unless git resolves the
 * directory it was aimed at to that very directory — see the module header and `rigWriteGate`.
 */
export async function rigGitCall(
  args: readonly string[],
  cwd: string,
  bound: number = RIG_GIT_TIMEOUT_MS,
  run: RigRunner = rigGitRunner(cwd),
): Promise<string> {
  const name = `git ${args.join(" ")}`;
  if (writesRepoConfig(args)) {
    const gate = await rigWriteGate(cwd, args);
    if (!gate.ok) {
      recordRigRefusal(gate.reason);
      return "";
    }
  }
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

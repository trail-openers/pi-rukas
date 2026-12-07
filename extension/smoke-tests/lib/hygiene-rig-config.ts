/**
 * lib/hygiene-rig-config.ts — where a rig's `git config` and `git remote` writes are allowed to land (#2875).
 *
 * A rig stamps the clone it builds with `git config user.name tester` and points its origin at a
 * synthetic URL with `git remote set-url`. Both resolve the repository they write by walking UP from
 * the cwd, and both write `.git/config` — which, for a worktree, is the config every sibling worktree
 * of that checkout reads. When the directory they were aimed at is not a repository (a `git init` that
 * failed, was killed, or had not run yet), the walk leaves the temp tree and the fixture's identity and
 * synthetic remote URL land in the enclosing repository's config, unannounced.
 *
 * Two independent defences, because neither alone is sufficient:
 *
 *   - `GIT_CEILING_DIRECTORIES`, naming the target's parent, stops git's discovery at the rig's own
 *     directory. It is the only lever git offers for this, and it is a floor rather than a ceiling:
 *     it bounds the depth, not the identity, of the repository git decides to write.
 *   - The proof below pins the identity. Before any config-writing call runs, `rev-parse --show-toplevel`
 *     — asked under the same ceiling, so an enclosing repository cannot answer for itself — must name
 *     the very directory the rig built. No answer means no repository, and an answer naming another
 *     directory means the rig's target is somebody else's tree. Either way the call is refused.
 *
 * The ceiling is a floor and the proof is an identity check, so the pair must hold at both layers: a
 * mutant that removes the ceiling is caught by the proof reddening, and a mutant that removes the proof
 * is caught by the enclosing config gaining a value it must never hold.
 *
 * Lives in its own module because the rig, the listing rig and the fence's own suite all need it, and
 * the rig is at the size cap.
 */

import path from "node:path";
import { execp } from "../../src/exec.ts";
import { assert } from "./assert-rig.ts";
import { gitTestEnv } from "./git-test-env.ts";

/** The rig's own bound on a scaffolding git call — a fixture budget, not a product bound. */
export const RIG_GIT_TIMEOUT_MS = 120_000;

/** The rig's git environment: an isolated HOME, so no real user config can be read or written. */
export function gitIdentity(): NodeJS.ProcessEnv {
  return {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  } as NodeJS.ProcessEnv;
}

/**
 * The environment for a rig call aimed at `dir`: git's upward discovery capped at `dir`.
 *
 * See the module header. Named for what it prevents rather than the variable it sets, so a call site
 * that forgot it reads as a missing defence and not as a missing option.
 */
export function cappedGitEnv(dir: string): NodeJS.ProcessEnv {
  return {
    ...gitIdentity(),
    GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(dir)),
  } as NodeJS.ProcessEnv;
}

/**
 * The argv git may not run outside the repository it was pointed at.
 *
 * `config` and `remote` are the two that WRITE a repository's configuration — `remote add` and
 * `remote set-url` write `remote.<name>.url`, and `config` writes whatever key it is handed. Every
 * other rig call reads, and a read that escaped merely reported the wrong repository.
 */
const WRITES_REPO_CONFIG = ["config", "remote"];

/** Is this argv one of the calls that write a repository's own configuration? */
export function writesRepoConfig(argv: readonly string[]): boolean {
  return argv.length > 0 && WRITES_REPO_CONFIG.includes(argv[0] ?? "");
}

/**
 * git's own answer to "which repository is `dir` in", uncapped on purpose.
 *
 * The rig's scaffolding never asks this question; the fence's suite does, because a row that explains
 * an accident has to be able to reproduce the conditions for it. `GIT_CEILING_DIRECTORIES` is deleted
 * from the environment rather than merely unset, so a harness that exports it cannot make the hazard
 * invisible and leave the suite green.
 */
export async function gitToplevelUncapped(dir: string, argv: readonly string[]): Promise<string> {
  // Built from the pieces rather than by removing the ceiling from `gitIdentity()`: the point of the
  // call is that no ceiling is in its environment, and a construction that cannot put one there says
  // that more honestly than setting it and taking it away again.
  const env = {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  } as NodeJS.ProcessEnv;
  const { stdout } = await execp("git", {
    argv: [...argv],
    cwd: dir,
    timeout: RIG_GIT_TIMEOUT_MS,
    env,
  });
  return stdout.trim();
}

/**
 * Refuse a config-writing rig call that cannot be proven to target the rig's own repository.
 *
 * Returns `undefined` when the call may run, and the reason when it may not. The caller turns a reason
 * into a named failure; this function never throws, because its callers are fixtures and a fixture that
 * threw is a suite that died.
 */
export async function rigWriteGate(
  tempRepo: string,
  argv: readonly string[],
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!writesRepoConfig(argv)) return { ok: true };
  let top: string;
  try {
    top = await gitToplevel(tempRepo);
  } catch {
    return {
      ok: false,
      reason: `refused git ${argv.join(" ")} in ${tempRepo}: git could not name a repository there at all, so the write would have gone to whatever encloses it`,
    };
  }
  if (top === "") {
    return {
      ok: false,
      reason: `refused git ${argv.join(" ")} in ${tempRepo}: that directory is not a git repository, so git would write the enclosing repository's config`,
    };
  }
  if (path.resolve(top) !== path.resolve(tempRepo)) {
    return {
      ok: false,
      reason: `refused git ${argv.join(" ")} in ${tempRepo}: git resolves it to ${top}, a repository the rig does not own`,
    };
  }
  return { ok: true };
}

/** The toplevel git reports for `dir` under the ceiling, or `""` where git finds no repository. */
async function gitToplevel(dir: string): Promise<string> {
  const { stdout } = await execp("git", {
    argv: ["rev-parse", "--show-toplevel"],
    cwd: dir,
    timeout: RIG_GIT_TIMEOUT_MS,
    env: cappedGitEnv(dir),
  });
  return stdout.trim();
}

/**
 * Record a rig's refusal as a named failure.
 *
 * A refusal is a real defect in the fixture — its `git init` did not produce a repository — so it
 * reddens the suite that made it. Suites that exist to inspect the refusal count the rows they provoked
 * and account for them themselves; nothing here silently forgives a row.
 */
export function recordRigRefusal(reason: string): void {
  assert(false, `rig refused: ${reason}`);
}

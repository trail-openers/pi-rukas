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
 * Two defences, and they are NOT interchangeable — which half carries which case is measured, and the
 * rows in `test-hygiene-rig-write-fence.ts` reproduce each case inside one process:
 *
 *   - `GIT_CEILING_DIRECTORIES`, naming the target's parent, stops git's discovery at the rig's own
 *     directory. This is the half that blocks the write: with only this removed, an unfinished
 *     directory inside a real repository resolves to that repository and the fixture's identity and
 *     synthetic remote URL land in its `.git/config`. The ceiling is a floor rather than a ceiling: it
 *     bounds the depth of the repository git finds, not its identity.
 *   - The proof below pins the identity. Before any config-writing call runs, `rev-parse --show-toplevel`
 *     — asked under the same ceiling — must name the very directory the rig built. No answer means no
 *     repository, and an answer naming another directory means the rig's target is somebody else's tree.
 *     Either way the call is refused, and the refusal is a named failure rather than silence.
 *
 *   The proof's own contribution is the second case: a target that is a repository git reports under
 *   another name — a path through a symlink, or a checkout of somebody else's tree — where no ceiling
 *   would stop the write and only the identity comparison refuses it. Against the ordinary unfinished
 *   directory the two collapse to one code path: the ceiling makes git answer "no repository", and the
 *   proof reports that refusal. A mutant that removes only the ceiling therefore reddens this suite
 *   because the gate's reason changes shape — it no longer says git named no repository at all, it
 *   names a repository the rig does not own — and the row that pins which half refused goes red. A
 *   mutant that removes only the proof reddens it through the symlinked-view case, where the target is
 *   a repository under another name. Neither removal is caught by the other's rows.
 *
 * What stays OUT of the classifier's reach: an alias defined in a repository's own config files rather
 * than on argv, which git resolves after the verb lookup and which this module cannot see without
 * becoming a second git. The rigs build their own repositories and define no aliases, and the
 * `GIT_CEILING_DIRECTORIES` ceiling above still bounds where such a write could land.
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
 * The subcommands that WRITE a repository's configuration.
 *
 * `config` and `remote` are the two — `remote add` and `remote set-url` write `remote.<name>.url`,
 * and `config` writes whatever key it is handed. Every other rig call reads, and a read that escaped
 * merely reported the wrong repository.
 */
export const REPO_CONFIG_WRITERS = ["config", "remote"];

/**
 * How many leading tokens of `argv` are git's own GLOBAL options, and so come before the subcommand.
 *
 * Git parses global options before the verb, so `git -c k=v config user.name x` IS a config write and
 * `git -C dir remote set-url …` IS a remote write. Classifying on `argv[0]` alone calls both reads and
 * skips the fence, which is how a fixture could reach an enclosing config with a flag in front of it.
 * Value-taking globals are consumed with their value in both `--opt=value` and `--opt value` form. An
 * option whose value is OPTIONAL in git's own synopsis (`--exec-path[=<path>]`) is valueless here, or
 * the bare form swallows the verb and the call behind it is read as the value.
 *
 * FAILS CLOSED: a leading `-`-prefixed token this table does not know returns `null`, which every
 * caller reads as "assume the write" rather than "assume the read". A new global option therefore
 * costs a refused fixture call, never an ungated write.
 *
 * A `-c` / `--config-env` that DEFINES an alias returns `null` for the same reason. Git resolves aliases
 * AFTER the verb lookup, so `git -c alias.x=config x user.name y` runs a config write while the verb the
 * classifier can see is `x`; resolving it would mean reimplementing git's alias lookup, and a second git
 * can disagree with the real one. Refusing every argv that carries its own alias definition costs a
 * fixture that defines none (see the module header for what that leaves unguarded).
 */
export function gitGlobalOptionSpan(argv: readonly string[]): number | null {
  let i = 0;
  while (i < argv.length) {
    const token = argv[i] ?? "";
    if (!token.startsWith("-")) return i;
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    // A short option can glue its value to its letter (`-ca=b`, `-Cdir`), so its name is the first two
    // characters however the rest of the token is spelled. A long option's name is everything before `=`.
    const short = !token.startsWith("--") && token.length > 2;
    if (short) {
      // `-pP` is two valueless flags; `-ca=b` is one flag with a glued value — both span this one token.
      const letter = token.slice(0, 2);
      // The glued spelling of an alias definition (`-calias.x=config`) never reaches the long-option arm
      // below, so it is refused here as well: one rule, both spellings, neither steppable past.
      if (letter === "-c" && definesAlias(token.slice(2))) return null;
      if (
        !VALUE_TAKING_GLOBAL_OPTIONS.includes(letter) &&
        !VALUELESS_GLOBAL_OPTIONS.includes(letter)
      ) {
        return null;
      }
      i++;
      continue;
    }
    if (VALUELESS_GLOBAL_OPTIONS.includes(name)) {
      i++;
      continue;
    }
    if (VALUE_TAKING_GLOBAL_OPTIONS.includes(name)) {
      // An alias defined on the command line is not a global option the classifier can reason about — it
      // renames the verb git will run. Checked before the span, so both the glued (`-calias.x=config`) and
      // the separate (`-c alias.x=config`) spellings refuse, and neither can be stepped past.
      // `-C`/`--super-prefix` take a path, never a config key, so only the two config globals are asked.
      if (CONFIG_ALIAS_DEFINERS.includes(name)) {
        // The assignment sits after `=` in this token (`-calias.x=c`, `--config-env=alias.x=E`), or in the
        // whole next token (`-c alias.x=c`). The leading `-` filter above already rules out a following
        // flag standing in for the value, so an absent one (end of argv) simply defines nothing.
        const value = eq === -1 ? (argv[i + 1] ?? "") : token.slice(eq + 1);
        if (definesAlias(value)) return null;
      }
      // `--opt=value` carries its value in the token; `--opt value` carries it in the next one.
      i += token.includes("=") ? 1 : 2;
      continue;
    }
    // `--exec-path` is spelled with an OPTIONAL value in git's synopsis — `--exec-path[=<path>]` — so it
    // belongs to neither table: the `=<path>` form carries its value in the token and spans one token,
    // and the bare form consumes no argument of its own, so whatever follows it is the verb as far as
    // this classifier can tell. That is what makes `["--exec-path","config","user.name","t"]` a write;
    // listing the option as value-taking made the bare form swallow the verb and report the call behind
    // it as a read. git's own behaviour, measured against the installed git: the `=<path>` form runs the
    // subcommand for real (it is the one that writes), and bare `--exec-path` prints the exec dir, exits
    // 0 and runs NO subcommand, so the bare form with a verb behind it has no observable outcome to
    // classify. Both are refused; only one of them could ever have written.
    if (name === "--exec-path") {
      i++;
      continue;
    }
    return null;
  }
  return i;
}

/** Globals that take no value, so the token after them can be the subcommand. */
const VALUELESS_GLOBAL_OPTIONS = [
  "--no-pager",
  "--paginate",
  "-p",
  "-P",
  "--no-replace-objects",
  "--bare",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-lazy-fetch",
  "--no-advice",
];

/**
 * Globals whose value is the token after them, or sits after `=` in the same token.
 *
 * `--exec-path` is spelled with an OPTIONAL value in git's synopsis — `--exec-path[=<path>]` — so it gets
 * its own arm below rather than a place in either table: with `=` it carries the path and spans one
 * token; bare it takes NO following token (git prints the exec dir and exits), and listing it as
 * value-taking made the bare form swallow the verb and report the config write behind it as a read.
 */
const VALUE_TAKING_GLOBAL_OPTIONS = [
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
];

/** The globals whose value is a config key, and can therefore define an alias. */
const CONFIG_ALIAS_DEFINERS = ["-c", "--config-env"];

/** Does this config assignment set a key in git's `alias.` section? Keys there are ASCII-case-insensitive. */
function definesAlias(assignment: string): boolean {
  // The glued short form (`-calias.x=c`) reaches here with its own `-c` still attached, because that
  // spelling puts the value in the same token as the letter.
  return assignment.replace(/^-c/, "").toLowerCase().startsWith("alias.");
}

/** Is this argv one of the calls that write a repository's own configuration?
 *
 * Fails closed: an argv whose leading flags cannot all be classified is answered `true`, because the
 * cost of refusing a fixture call is one red row and the cost of calling a config write a read is the
 * fixture's identity in somebody else's `.git/config`.
 */
export function writesRepoConfig(argv: readonly string[]): boolean {
  const span = gitGlobalOptionSpan(argv);
  if (span === null) return true;
  if (span >= argv.length) return false;
  return REPO_CONFIG_WRITERS.includes(argv[span] ?? "");
}

/**
 * git's own answer to "which repository is `dir` in", uncapped on purpose.
 *
 * The rig's scaffolding never asks this question; the fence's suite does, because a row that explains
 * an accident has to be able to reproduce the conditions for it. `GIT_CEILING_DIRECTORIES` is deleted
 * from the environment rather than merely unset, so a harness that exports it cannot make the hazard
 * invisible and leave the suite green.
 *
 * The argv it is handed must not WRITE — the point of the helper is that its discovery is uncapped, so
 * a `config` or `remote` through it can reach an enclosing repository. The fence's suite reaches for
 * `uncappedWriteRejectedAsNotARepo` below rather than routing a write through here.
 */
export async function gitToplevelUncapped(dir: string, argv: readonly string[]): Promise<string> {
  // Built from the pieces rather than by removing the ceiling from `gitIdentity()`: the point of the
  // call is that no ceiling is in its environment, and a construction that cannot put one there says
  // that more honestly than setting it and taking it away again.
  // Named, and passed as `env: <name>`: `test-verify-loop-git-env.ts` credits a spawn with the scrub
  // only when the call itself spells `env:` out, so a shorthand property would read as unscrubbed.
  const uncappedProbeEnv: NodeJS.ProcessEnv = {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
  const { stdout } = await execp("git", {
    argv: [...argv],
    cwd: dir,
    timeout: RIG_GIT_TIMEOUT_MS,
    env: uncappedProbeEnv,
  });
  return stdout.trim();
}

/**
 * Refuse a config-writing rig call that cannot be proven to target the rig's own repository.
 *
 * `{ ok: true }` when the call may run, `{ ok: false, reason }` when it may not — the reason naming the
 * call, the directory, and which of the two defences had nothing to say. The caller turns a reason into
 * a named failure; this function never throws, because its callers are fixtures and a fixture that threw
 * is a suite that died.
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
 * A config-writing call as git would run it with the ceiling REMOVED, recorded under the ceiling.
 *
 * A row about the ceiling has to show what git does when it cannot see the ceiling, and it must not
 * damage anything to do so. So the write is redirected with `--file` and the row's evidence is whether
 * the ENCLOSED repository's own `.git/config` stayed byte-identical — a git that walked out of the temp
 * tree answers 0; a git capped by the ceiling answers 128, "not a git repository".
 *
 * The redirect path is required to be absolute for that reason. `git config --file <path>` resolves a
 * RELATIVE path against the repository git discovered, not against the cwd: a bare name handed to an
 * uncapped git escaping the temp tree would write `<enclosing-repo>/leaked.cfg` instead of the
 * throwaway under `dir`, and the probe would have dirtied the very repository the row is guarding.
 */
export async function uncappedWriteRejectedAsNotARepo(
  dir: string,
  redirectFile: string,
): Promise<{ code: number | null; stderr: string }> {
  if (!path.isAbsolute(redirectFile)) {
    throw new Error(
      "uncapped write probe needs an absolute --file target; a relative one is resolved inside the repository git discovers",
    );
  }
  const argv = ["--file", redirectFile, "--add", "user.name", "tester"];
  if (!writesRepoConfig(["config", ...argv])) {
    throw new Error("uncapped write probe asked for argv that is not a config write");
  }
  try {
    await gitToplevelUncapped(dir, ["config", ...argv]);
    return { code: 0, stderr: "" };
  } catch (err) {
    const e = err as { code?: number | null; stderr?: string };
    return { code: e.code ?? null, stderr: String(e.stderr ?? "") };
  }
}

/**
 * What `rev-parse --show-toplevel` answers for `dir` under the ceiling, or the rejection it raised.
 *
 * The gate swallows this answer into its own sentence, so a row that wants to know whether the proof
 * really SAW a foreign toplevel — as opposed to failing earlier, when git named no repository at all —
 * has to ask the question itself. `gitToplevel` is the gate's own read, ceiling and all.
 */
export async function cappedToplevelAnswer(
  dir: string,
): Promise<{ top: string } | { error: true }> {
  try {
    return { top: await gitToplevel(dir) };
  } catch {
    return { error: true };
  }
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

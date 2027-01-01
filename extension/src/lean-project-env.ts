/**
 * lean-project-env — the ONE environment lean runs text the repository or the caller wrote with (#2676,
 * #2800): verify tiers, ci's full tier, the roster, per-file and frozen runs, the runner preflight, the
 * formatter, the freeze check, the compiler canary, the oracle repair and blocked-build runs,
 * `.pi/worktree-setup`, the direct gate's legs and the caller's commands — the list
 * `test-lean-project-env-guard.ts` holds. Proof review checks keep their stricter allow-list
 * (`proofCheckEnv`) and take the toolchain locations and the git resets from here.
 *
 * A project's tests are not the driver: they get the driver's env minus its knobs (`verifyChildEnv`) and
 * minus every way to the operator's forge login —
 *   - the forge token variables, the SSH agent, askpass helpers, and git config injected through the
 *     environment (`GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`, `GIT_CONFIG_PARAMETERS`), which can carry an
 *     `http.extraheader` token; in their place the {@link GIT_RESETS}, so a credential helper or a header in
 *     the system config, an included file or the clone's own config does not answer either;
 *   - `GH_CONFIG_DIR` and `GLAB_CONFIG_DIR` point at an empty directory, so a token-less CLI cannot fall
 *     back to a stored login;
 *   - `HOME` is a directory of lean's own, so `~/.git-credentials`, `~/.netrc`, `~/.config/gh` and a
 *     credential helper in `~/.gitconfig` are not where a tool looks. Its `.gitconfig` carries only the
 *     operator's `user.name`, `user.email` and `init.defaultBranch`, so a suite that commits in a
 *     repository of its own still can, and not the operator's `safe.directory` trust (`lean-project-home.ts`); `XDG_CONFIG_HOME` follows
 *     `HOME`; git over SSH is refused (`GIT_SSH_COMMAND=false`, which also overrides a `core.sshCommand`),
 *     because ssh reads its keys from the account's home, not `$HOME`.
 *
 * Why a home of its own rather than the real one: no process of the same account can be kept from a file
 * it can name without a sandbox, and the real home cannot be shown without its credential files unless it
 * is copied. So the toolchain locations that default to the real home are pointed back at it instead —
 * {@link toolchainHomeEnv} — and a warm cache stays warm. PATH, TMPDIR, the locale, proxies and every
 * other variable pass as they were.
 *
 * This is a guardrail against a test that uses the login by accident, not a boundary: a command that
 * reads a path under the account's home by name still reads it. Confinement is the sandbox's job.
 * When `tree` is supplied, Python projects also get their own import roots ahead of the caller's
 * `PYTHONPATH`; non-Python trees keep the caller's value unchanged.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { FORGE_CONFIG_DIR_VARS, FORGE_TOKEN_VARS } from "./child-forge-env.ts";
import { importEnv } from "./lean-import-env.ts";
import { projectHome } from "./lean-project-home.ts";
import { verifyChildEnv } from "./work-driver-verify-cmd.ts";

/** Internal base-probe context; project commands must not inherit a stale value. */
export const BASELINE_HEAD_SHA_ENV = "PI_RUKAS_BASELINE_HEAD_SHA";

/** Variables that carry or reach a forge or git login, removed from every project command. */
export const PROJECT_CREDENTIAL_VARS: readonly string[] = [
  ...FORGE_TOKEN_VARS,
  "GITHUB_ENTERPRISE_TOKEN",
  "OAUTH_TOKEN",
  "CI_JOB_TOKEN",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "SSH_ASKPASS",
  "GIT_ASKPASS",
  "GIT_SSH",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
];
const GIT_CONFIG_PAIR = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;

/**
 * Git settings reset for every git a project command runs, read after the system, global, repository and
 * included files: an empty `credential.helper` empties the helper list (URL-scoped helpers included), an
 * empty `http.extraheader` empties the headers. A header scoped to a URL is reset only for that URL, so
 * {@link gitResets} adds the two public forge hosts and the enterprise hosts the environment names.
 */
const GIT_RESETS: ReadonlyArray<readonly [string, string]> = [
  ["credential.helper", ""],
  ["http.extraheader", ""],
  ["http.https://github.com/.extraheader", ""],
  ["http.https://gitlab.com/.extraheader", ""],
];

/**
 * The variables that name a forge other than the public hosts: `gh`'s and `glab`'s host and the
 * self-hosted runners' URLs. A value may be a bare host or a URL; the host part is what a
 * URL-scoped header section is keyed by.
 */
const FORGE_HOST_VARS: readonly string[] = [
  "GH_HOST",
  "GITHUB_SERVER_URL",
  "GITLAB_HOST",
  "GITLAB_URL",
];

/** A project command whose environment cannot be built safely: the command is refused, not run unguarded. */
export class ProjectEnvError extends Error {
  override readonly name = "ProjectEnvError";
}

/**
 * Every `http.<url>.extraheader` git can see from the process's directory: the system, global and
 * included files, and the repository the process runs in (a project command runs in a worktree of it,
 * which shares that repository's config). Git has no wildcard reset, and a URL-scoped header answers
 * only the URL it is keyed by, so each key the operator's config carries is reset by name.
 */
function visibleExtraheaderKeys(base: NodeJS.ProcessEnv): string[] {
  const read = spawnSync("git", ["config", "--name-only", "--get-regexp", "^http\\."], {
    env: base,
    encoding: "utf8",
  });
  // Exit 1 is git's "no key matches": an empty list. Anything else is an answer that was not given, and
  // an empty list from it would run the command with no resets at all.
  if (read.error === undefined && read.status === 1) return [];
  if (read.error !== undefined || read.status !== 0 || typeof read.stdout !== "string") {
    const why = read.error?.message ?? (read.stderr?.trim() || `exit ${String(read.status)}`);
    throw new ProjectEnvError(
      `git could not list the http headers it would send (${why}); the project command is refused, since a header it did not list would reach the remote`,
    );
  }
  return read.stdout.split("\n").filter((key) => /^http\..+\.extraheader$/i.test(key));
}

/**
 * The git resets for one project command: {@link GIT_RESETS}, an empty `http.<url>/.extraheader` for
 * every such key {@link visibleExtraheaderKeys} finds, and the same for each host the environment names,
 * both schemes. The named hosts cover a checkout whose config the process cannot see (its directory is
 * elsewhere); the visible keys cover every other host the operator's config holds a header for.
 */
export function gitResets(base: NodeJS.ProcessEnv = process.env): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [...GIT_RESETS];
  const seen = new Set(out.map(([key]) => key));
  const add = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push([key, ""]);
  };
  for (const key of visibleExtraheaderKeys(base)) add(key);
  for (const name of FORGE_HOST_VARS) {
    const host = (base[name] ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (host === "") continue;
    for (const scheme of ["https", "http"]) add(`http.${scheme}://${host}/.extraheader`);
  }
  return out;
}

/**
 * Where toolchains keep caches and installs under the account's home, by the variable each one reads:
 * pip, uv, go's build cache and deno under `XDG_CACHE_HOME`; uv's Pythons and pnpm's store under
 * `XDG_DATA_HOME`; user site-packages under `PYTHONUSERBASE`; then npm, bun, cargo, rustup, go, gradle,
 * and the version managers whose shims on PATH look for their root under the home.
 */
const TOOLCHAIN_HOME: ReadonlyArray<readonly [string, string]> = [
  ["XDG_CACHE_HOME", ".cache"],
  ["XDG_DATA_HOME", ".local/share"],
  ["PYTHONUSERBASE", ".local"],
  ["npm_config_cache", ".npm"],
  ["BUN_INSTALL_CACHE_DIR", ".bun/install/cache"],
  ["CARGO_HOME", ".cargo"],
  ["RUSTUP_HOME", ".rustup"],
  ["GOPATH", "go"],
  ["GRADLE_USER_HOME", ".gradle"],
  ["PYENV_ROOT", ".pyenv"],
  ["RBENV_ROOT", ".rbenv"],
  ["ASDF_DATA_DIR", ".asdf"],
  ["VOLTA_HOME", ".volta"],
  ["NVM_DIR", ".nvm"],
];

/** Each toolchain location as `base` sets it, or where the tool would have looked under `base.HOME`. */
export function toolchainHomeEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, rel] of TOOLCHAIN_HOME) {
    const value = base[name] ?? (base.HOME ? path.join(base.HOME, rel) : undefined);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** Git config given through the environment (`GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`), read after every file. */
export function gitConfigEnv(
  pairs: ReadonlyArray<readonly [string, string]>,
): Record<string, string> {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${String(i)}`] = key;
    env[`GIT_CONFIG_VALUE_${String(i)}`] = value;
  });
  return env;
}

/** The environment a project command started in `tree` runs with: see the module comment for each rule. */
export function projectCommandEnv(
  base: NodeJS.ProcessEnv = process.env,
  tree?: string,
): NodeJS.ProcessEnv {
  const env = verifyChildEnv(base);
  Reflect.deleteProperty(env, BASELINE_HEAD_SHA_ENV);
  for (const name of Object.keys(env))
    if (PROJECT_CREDENTIAL_VARS.includes(name) || GIT_CONFIG_PAIR.test(name))
      Reflect.deleteProperty(env, name);
  const { home, forge } = projectHome(base);
  Object.assign(env, toolchainHomeEnv(base));
  for (const name of FORGE_CONFIG_DIR_VARS) env[name] = forge;
  const imports = tree === undefined ? {} : importEnv(tree, base);
  return Object.assign(env, imports, gitConfigEnv(gitResets(base)), {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: "false",
  });
}

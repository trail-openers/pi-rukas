/**
 * child-forge-env — the child half of the ambient-forge-login split (#2160).
 *
 * Every helper subagent used to inherit the operator's forge login: the five
 * forge token variables pass straight through the child env, and `gh`/`glab`
 * fall back to the operator's own config dir when no token is set. A child
 * that ran one `gh pr merge` was acting with the operator's credentials, so
 * the text classifier was the only thing standing between a careless prompt
 * and a landing. Reads now go through the parent's `forge_read` tool
 * (`forge-read-broker.ts`); this module removes the login the helper no
 * longer needs.
 *
 * The rule is a DELETE, never an assignment of `undefined`: `childEnvFor`
 * filters undefined values out of its spread, but the resume-reattach site
 * copies only defined values into its own object, and an `env[k] = undefined`
 * there serialises as the literal string "undefined" for `gh` — the same
 * unset-vs-undefined trap `scrubGitLocation` (git-env.ts) avoids the same way.
 *
 * The role delete below is a co-owned invariant with `child-role-env.ts`: this
 * module strips the role NAME from the copied parent env, and that module owns
 * the stamp of the dispatched role — neither half may be judged complete
 * without the other.
 *
 * The strip reaches SPAWNED HELPER CHILDREN and nothing else. The driver's own
 * forge execs — `glabCreateEnv` below — are copies of the run's env that keep
 * every credential: they run in the driver process, which is the process that
 * holds the operator's login, and a stripped create cannot open an MR on a
 * private project.
 *
 * `GH_CONFIG_DIR` / `GLAB_CONFIG_DIR` point at a per-child EMPTY directory so
 * a token-less child cannot quietly fall back to the operator's config. Both
 * variables are set even when only one CLI is in use: an unset one is a
 * fallback path, and the whole point is that a helper has none. The directory
 * is created here, so the child's CLI finds a real empty config root rather
 * than a dangling path. When no directory could be made, BOTH roots are
 * DELETED rather than left as inherited: a config root is half of a login —
 * `gh` reads an `hosts.yml`/`oauth_token` out of it with no token in the env at
 * all — so an inherited operator root in a token-less child is the very
 * fallback this module exists to close.
 *
 * The threat model, stated honestly: helpers run as the operator's UID, so this
 * module's own env edits are not a fence — a helper that re-points `GH_CONFIG_DIR`
 * sees whatever it names. What closes that route is the guard beside it:
 * `child-forge-read-guard.ts` refuses a `bash` or `read` call naming a protected
 * config root, judging the set the PARENT resolved and handed down
 * (`PI_ENSEMBLE_FORGE_PROTECTED_PATHS`, `PI_ENSEMBLE_FORGE_PROTECTED_HOMES`) rather
 * than anything the child's env says, so unsetting or re-pointing a variable here
 * restores no access. Both halves are guardrails against a child's own bad
 * judgement, not security boundaries: what never reaches a `tool_call` hook — a
 * `node:fs` read inside a `codemode` script, a detached grandchild, a path
 * assembled at run time — is outside them by construction, which is why an exposed
 * token is rotated by the operator. Confinement remains the sandbox's job.
 *
 * Ops keeps the login: it is the only role that lands work, and it is the one
 * role that must be able to run `gh`/`glab` itself. The parent session keeps
 * it too — it spawns no forge strip, so this module never touches it, and the
 * driver's forge execs issued from that process are untouched by design.
 */

import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORGE_READ_SECRET_ENV, FORGE_READ_SOCKET_ENV } from "./child-forge-read-activation.ts";
import {
  FORGE_PROTECTED_HOMES_ENV,
  FORGE_PROTECTED_PATHS_ENV,
  forgeHomesFrom,
  protectedForgeHomesEnvValue,
  protectedForgePathsEnvValue,
} from "./child-forge-read-roots.ts";
import { CHILD_ROLE_ENV } from "./child-role-env.ts";
import { withoutCallerMerge } from "./lean-caller-merge.ts";
import {
  DIRECT_REVIEW_SKIP_ENV,
  DIRECT_REVIEW_SKIP_LAND_ENV,
} from "./lean-direct-proof-review-switch.ts";
import { trace } from "./trace.ts";

/** The five variables that carry a forge login to `gh` / `glab`. */
export const FORGE_TOKEN_VARS = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GITLAB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITLAB_ACCESS_TOKEN",
] as const;

/** The two config roots the CLIs fall back to when no token is present. */
export const FORGE_CONFIG_DIR_VARS = ["GH_CONFIG_DIR", "GLAB_CONFIG_DIR"] as const;

/** The role that keeps every credential: the one role that lands work. */
export const OPS_ROLE = "ops";

/**
 * The env a `glab mr create` is issued with.
 *
 * The create is a DRIVER exec, not a helper subagent, so it runs with the run's
 * own credentials: the source env is copied and NOTHING is removed or redirected.
 * The strip below (`forgeReadChildEnv`) is for spawned helper children only, and
 * applying it here was the bug — the create reached a private project with no
 * `GITLAB_TOKEN` and a fresh empty config root, and the forge answered 404. A
 * `glab auth login` is no remedy on that env either, because the redirected root
 * is not the one glab reads its stored login from. The driver and the parent
 * session are the same process holding the operator's login; this is the path
 * that lands work, the same one `keepsForgeLogin` reserves for ops.
 *
 * `CI` is the flag glab and its prompt library read as "nobody is here", and
 * `GIT_TERMINAL_PROMPT=0` is git's own version of the same answer. Together with
 * the argv's `-y` they are what keeps a create from asking a question the driver
 * cannot answer. The descriptor that question would be read from is closed
 * elsewhere: `execp`'s argv form ends the child's stdin, so even a prompt none
 * of these flags suppresses reads EOF instead of blocking.
 *
 * `source` is the env copied, and defaults to `process.env` — a test states its
 * own credentials rather than inheriting whatever the suite process carries.
 *
 * The one pair that does NOT travel is `PI_ENSEMBLE_FORGE_READ_SOCKET` and
 * `PI_ENSEMBLE_FORGE_READ_SECRET`: that broker pair is the PARENT's own — it
 * authenticates `forge_read` from a helper child that has no login — and a
 * driver exec is neither, so it gets the credentials and none of the socket.
 */
export function glabCreateEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined) env[k] = v;
  }
  // Deleted, never assigned `undefined` — see `buildChildForgeEnv`.
  Reflect.deleteProperty(env, FORGE_READ_SOCKET_ENV);
  Reflect.deleteProperty(env, FORGE_READ_SECRET_ENV);
  env.CI = "1";
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

/** True when this role's child keeps the operator's forge login. */
export function keepsForgeLogin(role: string): boolean {
  return role.trim().toLowerCase() === OPS_ROLE;
}

/**
 * A per-child empty forge-config directory. The name carries the pid, a clock
 * and a random suffix so two children of one parent never share it, and
 * `pi-rukas-forge-config-` so a leftover is recognisable to whoever sweeps the
 * temp root. Created eagerly — the child's CLI must find a real empty config
 * root, not a dangling path — and it stays EMPTY: a `gh` that finds a stray
 * file in its config root is a different, worse failure than one that finds
 * none (the spawn-path assertion in test-child-forge-credentials.ts is the
 * detector).
 *
 * `root` is the directory the config dir is made IN. `spawn-permission.ts`
 * passes the broker's own `mkdtemp` directory, so the socket and this dir are
 * siblings under one 0700 tree that one teardown removes when the child exits,
 * and a sibling child cannot guess the name. Called without a `root` — the
 * reattach path, and any path that strips without serving a broker — it makes a
 * private `mkdtemp` dir of its own, so the returned path is always a whole
 * directory the caller may `rmSync`: never a sibling name inside a temp root
 * someone else owns. In that root-less arm — the reattach path — the directory
 * is allocated here and this module never removes it: the caller owns it.
 */
export function createChildForgeConfigDir(root?: string): string {
  const parent = root ?? mkdtempSync(join(tmpdir(), "pi-rukas-forge-"));
  const dir = join(
    parent,
    `pi-rukas-forge-config-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Strip the ambient forge login from a child env, in place: the five token
 * variables are DELETED and both config roots point at `configDir`.
 *
 * Returns the names it removed, so a caller can trace what it took. An ops
 * child keeps its forge login and returns `[]` for those credentials; the
 * review-arm variables are stripped for every role. Same signature, one call
 * site per spawn path, no branch at the call site that could be forgotten.
 */
export function stripForgeCredentials(
  env: Record<string, string | undefined>,
  role: string,
  configDir: string,
): string[] {
  // The review arm and its separate landing opt-in belong to the engine process.
  Reflect.deleteProperty(env, DIRECT_REVIEW_SKIP_ENV);
  Reflect.deleteProperty(env, DIRECT_REVIEW_SKIP_LAND_ENV);
  if (keepsForgeLogin(role)) return [];
  const removed: string[] = [];
  for (const name of FORGE_TOKEN_VARS) {
    if (name in env) {
      removed.push(name);
      // `Reflect.deleteProperty` is the operation that actually removes the key;
      // assigning `undefined` — biome's suggested `noDelete` fix — leaves the key
      // present and serialises as the string "undefined". See `buildChildForgeEnv`.
      Reflect.deleteProperty(env, name);
    }
  }
  // The token delete comes FIRST and is unconditional. The redirect below is the
  // part that can be unavailable (no config root could be made), and a child
  // must never keep its login because the redirect failed. An EMPTY `configDir`
  // means "no config root is available", and both roots are then DELETED rather
  // than left as inherited: a config root is half of a login — `gh` reads an
  // `hosts.yml`/`oauth_token` out of it with no token in the env at all — so an
  // inherited operator root surviving a token strip is the fallback this whole
  // strip exists to close. An absent root is the honest answer: the CLI has
  // nothing to fall back to, where a dangling path would make it error instead.
  for (const name of FORGE_CONFIG_DIR_VARS) {
    Reflect.deleteProperty(env, name);
    if (configDir !== "") env[name] = configDir;
  }
  if (removed.length > 0) {
    trace(`child-forge-env: removed ${removed.join(", ")} from the ${role} child env`);
  }
  return removed;
}

/**
 * Build one child env from the parent's: a plain copy of `source` (only
 * defined values), with a non-ops child's forge login removed and its config
 * roots pointed at `configDir`. An EMPTY `configDir` means "no config root is
 * available": the tokens are still deleted and both roots are deleted with them
 * rather than left inherited — see `stripForgeCredentials`.
 *
 * `PI_ENSEMBLE_FORGE_READ_SOCKET` and `PI_ENSEMBLE_FORGE_READ_SECRET` are the
 * broker pair, and they travel together or not at all. Both are set only when
 * the caller names a `socketPath` AND the `secret` that broker checks; otherwise
 * BOTH are DELETED, so a child whose parent served no broker (the reattach path)
 * never holds a socket path or a key from an earlier spawn or from an outer
 * pi-rukas. This socket answers CONTENT, so a stale path is a listener someone
 * else may own — and half a pair is the same hazard by another route: a path with
 * no key leaves the child unable to authenticate whoever answers, and a key with
 * no path is a secret with nothing to prove. An absent broker is therefore two
 * absent variables, never a wrong pair or half of one. The child's own predicate
 * (`forgeReadAvailableForRole`) requires both, so a half-pair env registers no
 * tool at all rather than one that can only refuse.
 *
 * A caller that names a path and holds no key therefore gets the DELETE branch,
 * not a minted key. The key is the thing the broker on the other end checks, so
 * minting one here would publish a pair whose server does not exist: the child
 * would dial a listener nobody bound and be unable to tell it from a stranger —
 * the exact state the delete exists to make unreachable. The pair is complete
 * only when the caller that bound the socket hands down the key it bound it with.
 */
export function buildChildForgeEnv(
  source: NodeJS.ProcessEnv,
  role: string,
  configDir: string,
  socketPath?: string,
  secret?: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined) env[k] = v;
  }
  // The role is the spawner's to stamp, never the parent's to hand down: a
  // session that carries `PI_ENSEMBLE_ROLE` is the NORMAL parent (every
  // dispatch, re-ask and continuation runs inside one), and a copy that kept
  // the inherited name let a child the stamp left unstamped be judged — or
  // exempted — by a role nobody dispatched it as. `childEnvFor`
  // (write-fence-contract.ts) is the in-repo contrast for the name's owner:
  // it overwrites the key with the dispatched role, and here the child owns it
  // only when its spawner stamps one. DELETED at this shared copy point — the
  // one place the five helper-child builders funnel through, above any stamp a
  // caller may add later — with the same `Reflect.deleteProperty` discipline
  // the forge names below use: an `env[k] = undefined` here survives the
  // reattach copy as the literal string "undefined".
  Reflect.deleteProperty(env, CHILD_ROLE_ENV);
  withoutCallerMerge(env);
  stripForgeCredentials(env, role, configDir);
  // The protected set travels with the strip, in the ONE place every child env is
  // built. The read guard judges the paths in `PI_ENSEMBLE_FORGE_PROTECTED_PATHS`,
  // and a set a call site has to remember to set is a set one call site forgets:
  // the reattach and re-ask paths each build their env here and each left the child
  // with no set to judge, which the guard reads as "nothing published" rather than
  // as "nothing protected". Resolved from the PARENT's env, at dispatch time, so a
  // child that unsets or re-points its own variable cannot shrink what it was given.
  if (!keepsForgeLogin(role)) {
    const homes = forgeHomesFrom(source);
    env[FORGE_PROTECTED_PATHS_ENV] = protectedForgePathsEnvValue(source, homes);
    env[FORGE_PROTECTED_HOMES_ENV] = protectedForgeHomesEnvValue(homes);
  } else {
    // Ops owns the login and is exempt from the read rule; a stale set in its env
    // would be judged by nothing and read by a wrapper as a promise.
    Reflect.deleteProperty(env, FORGE_PROTECTED_PATHS_ENV);
    Reflect.deleteProperty(env, FORGE_PROTECTED_HOMES_ENV);
  }
  if (socketPath && secret) {
    env.PI_ENSEMBLE_FORGE_READ_SOCKET = socketPath;
    env.PI_ENSEMBLE_FORGE_READ_SECRET = secret;
  }
  // DELETED, never assigned `undefined`: this env reaches `childEnvFor`'s spread
  // and the reattach site's own copy, and an `undefined` value there serialises as
  // the literal string "undefined" for the child (`scrubGitLocation`, git-env.ts,
  // avoids the same trap). `Reflect.deleteProperty` is `delete` written so biome's
  // recommended `noDelete` stays quiet: its autofix is the `undefined` assignment
  // this line exists to prevent, so the rule cannot be obeyed by its own advice.
  else {
    Reflect.deleteProperty(env, "PI_ENSEMBLE_FORGE_READ_SOCKET");
    Reflect.deleteProperty(env, "PI_ENSEMBLE_FORGE_READ_SECRET");
  }
  return env;
}

/**
 * The one child-env construction that every non-ops path funnels through:
 * copy `source`, strip the forge login from a helper child, redirect its
 * config roots, and name the parent's forge_read socket when there is one.
 * Ops children and the parent are returned unchanged apart from the copy.
 *
 * `configDir` is the caller's when it has one (the spawn path passes the dir
 * that shares its parent with this child's broker socket, so one teardown
 * removes both); otherwise a fresh private temp dir of this child's own. When
 * even that cannot be made — the temp root is unwritable — the child is built
 * with NO config root at all: the tokens and both config roots are gone either
 * way, so an unwritable temp root degrades the child to no forge access rather
 * than to the operator's login.
 *
 * `secret` is the broker's other half (#2160 adversarial round 1) and is handed
 * to the child only beside the socket that needs it — see `buildChildForgeEnv`.
 */
export function forgeReadChildEnv(
  source: NodeJS.ProcessEnv,
  role: string,
  socketPath?: string,
  configDir?: string,
  secret?: string,
): Record<string, string> {
  let dir = "";
  if (!keepsForgeLogin(role)) {
    dir = configDir ?? "";
    if (!dir) {
      try {
        dir = createChildForgeConfigDir();
      } catch (err) {
        trace(
          `child-forge-env: no forge config root could be made — the child gets no config root at all: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
  return buildChildForgeEnv(source, role, dir, socketPath, secret);
}

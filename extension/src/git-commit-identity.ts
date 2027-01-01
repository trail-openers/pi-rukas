/** A driver-authored commit must not depend on the host's git identity. */
import type { ExecFn } from "./worktree.ts";

/** The fallback used only after git reports that no identity is available. */
const DRIVER_COMMIT_IDENTITY = [
  "-c",
  "user.name=pi-rukas",
  "-c",
  "user.email=driver@localhost",
] as const;

const GIT_IDENTITY_ROLES = [
  ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL"],
  ["GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"],
] as const;

function withoutPartialIdentity(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean = { ...env };
  for (const [name, email] of GIT_IDENTITY_ROLES) {
    if (!clean[name]?.trim() || !clean[email]?.trim()) {
      delete clean[name];
      delete clean[email];
    }
  }
  return clean;
}

function hasPartialIdentity(env: NodeJS.ProcessEnv): boolean {
  return GIT_IDENTITY_ROLES.some(
    ([name, email]) =>
      (env[name] !== undefined || env[email] !== undefined) &&
      (!env[name]?.trim() || !env[email]?.trim()),
  );
}

const GLOBAL_VALUE_OPTIONS = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--config-env",
]);

function isCommit(argv: readonly string[]): boolean {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (GLOBAL_VALUE_OPTIONS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return arg === "commit" || arg === "commit-tree";
  }
  return false;
}

function missingIdentity(err: unknown): boolean {
  const e = err as { message?: unknown; stderr?: unknown };
  const text = `${typeof e?.message === "string" ? e.message : String(err)}\n${
    typeof e?.stderr === "string" ? e.stderr : ""
  }`;
  return /author identity unknown|please tell me who you are|unable to auto-detect email address|empty ident name/i.test(
    text,
  );
}

/**
 * Run git without changing an identity it already has.
 *
 * The first attempt is the caller's exact argv. Only a commit whose git error
 * reports a missing identity is retried with the driver identity; other
 * commands and failures are surfaced unchanged. On retry, an incomplete
 * environment pair is removed first; if git still cannot identify the commit,
 * the driver identity is supplied. Complete environment identities keep their
 * precedence.
 */
export async function gitWithDriverIdentity(
  exec: ExecFn,
  cwd: string,
  argv: string[],
  opts: {
    timeout?: number;
    maxBuffer?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<{ stdout: string; stderr?: string }> {
  const run = (args: string[], env: NodeJS.ProcessEnv | undefined = opts.env) =>
    exec("git", {
      argv: args,
      cwd,
      timeout: opts.timeout ?? 120_000,
      maxBuffer: opts.maxBuffer ?? 8 * 1024 * 1024,
      ...(env === undefined ? {} : { env }),
    });
  try {
    return await run(argv);
  } catch (err) {
    if (!isCommit(argv) || !missingIdentity(err)) throw err;
    const env = opts.env ?? process.env;
    const cleanEnv = withoutPartialIdentity(env);
    if (hasPartialIdentity(env)) {
      try {
        return await run(argv, cleanEnv);
      } catch (retryErr) {
        if (!missingIdentity(retryErr)) throw retryErr;
      }
    }
    return run([...DRIVER_COMMIT_IDENTITY, ...argv], cleanEnv);
  }
}

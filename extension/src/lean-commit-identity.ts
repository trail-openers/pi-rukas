/** A driver-authored commit must not depend on the host's git identity. */
import type { ExecFn } from "./worktree.ts";

/** Require an explicit identity instead of letting Git invent a missing half. */
const CONFIG_ONLY = ["-c", "user.useConfigOnly=true"] as const;

/** The fallback used only after git reports that no complete identity is available. */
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
const EMAIL_KEY = "EMAIL";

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

function commitCommand(argv: readonly string[]): number | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (GLOBAL_VALUE_OPTIONS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (arg === "commit" || arg === "commit-tree") return i;
    return undefined;
  }
  return undefined;
}

/** Put git options after caller global options, so a partial `-c user.*` cannot win. */
function commitArgv(argv: readonly string[], index: number, driver: boolean): string[] {
  return [
    ...argv.slice(0, index),
    ...CONFIG_ONLY,
    ...(driver ? DRIVER_COMMIT_IDENTITY : []),
    ...argv.slice(index),
  ];
}

function identityProbeArgv(
  argv: readonly string[],
  index: number,
  role: "AUTHOR" | "COMMITTER",
  email: string,
): string[] {
  return [
    ...argv.slice(0, index),
    ...CONFIG_ONLY,
    "-c",
    `user.email=${email}`,
    "var",
    `GIT_${role}_IDENT`,
  ];
}

function missingIdentity(err: unknown): boolean {
  const e = err as { message?: unknown; stderr?: unknown };
  const text = `${typeof e?.message === "string" ? e.message : String(err)}\n${
    typeof e?.stderr === "string" ? e.stderr : ""
  }`;
  return /(?:author|committer) identity unknown|please tell me who you are|unable to auto-detect email address|empty ident name/i.test(
    text,
  );
}

/**
 * Run git without changing an identity it already has.
 *
 * Commit and commit-tree first run with `user.useConfigOnly=true`: Git still
 * uses a complete environment or configured identity, but refuses to invent
 * the missing half of a partial one. A missing-identity error is retried with
 * the original argv when EMAIL supplies a complete existing identity, and
 * otherwise with the driver identity; other commands and failures are surfaced
 * unchanged. Incomplete environment pairs are removed before every attempt,
 * while complete environment identities keep their precedence. EMAIL is
 * removed on fallback for the same reason.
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
  const commandIndex = commitCommand(argv);
  if (commandIndex === undefined) return run(argv);
  const env = opts.env ?? process.env;
  const cleanEnv = withoutPartialIdentity(env);
  const fallbackEnv = { ...cleanEnv };
  delete fallbackEnv[EMAIL_KEY];
  try {
    return await run(
      commitArgv(argv, commandIndex, false),
      hasPartialIdentity(env) ? cleanEnv : opts.env,
    );
  } catch (err) {
    if (!missingIdentity(err)) throw err;
    const fallback = () => run(commitArgv(argv, commandIndex, true), fallbackEnv);
    const email = cleanEnv[EMAIL_KEY];
    if (email === undefined || email.trim() === "") return fallback();

    // useConfigOnly intentionally ignores EMAIL. Probe with it as an explicit
    // email, then retry the original argv so config keeps its normal precedence.
    for (const role of ["AUTHOR", "COMMITTER"] as const) {
      try {
        await run(identityProbeArgv(argv, commandIndex, role, email), cleanEnv);
      } catch (probeErr) {
        if (!missingIdentity(probeErr)) throw probeErr;
        return fallback();
      }
    }
    try {
      return await run(argv, cleanEnv);
    } catch (retryErr) {
      if (!missingIdentity(retryErr)) throw retryErr;
    }
    return fallback();
  }
}

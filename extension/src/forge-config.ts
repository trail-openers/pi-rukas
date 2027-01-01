/** `.pi/forge` parsing and worktree-aware config discovery. */

import path from "node:path";
import type { execp } from "./exec.ts";

/** The transport a cycle's forge work uses: the host CLIs or `tehas-forge`. */
export type ForgeBackend = "cli" | "tehas";

/** `.pi/forge` config: required `type`, optional `host=…` and `backend=tehas`. */
export interface ForgeConfig {
  type: "github" | "gitlab";
  host?: string;
  backend?: ForgeBackend;
}

/**
 * Read the `.pi/forge` config file.
 *
 * Format (one `key=value` per line, `#` comments):
 * ```
 * type=gitlab
 * host=gitlab.mycompany.com
 * backend=tehas
 * ```
 * `type` is required: a file without a valid `type` line is not a config,
 * even one carrying a valid `backend` line. Unrecognised values are ignored
 * on every key. Returns `undefined` for a missing or malformed file.
 */
export function parseForgeConfig(content: string): ForgeConfig | undefined {
  const lines = content.split("\n");
  let type: "github" | "gitlab" | undefined;
  let host: string | undefined;
  let backend: ForgeBackend | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim();
    if (key === "type") {
      if (value === "github" || value === "gitlab") type = value;
      // unknown type → ignore the line
    } else if (key === "host") {
      if (value) host = value;
    } else if (key === "backend") {
      if (value === "cli" || value === "tehas") backend = value;
    }
  }
  if (!type) return undefined;
  return { type, ...(host ? { host } : {}), ...(backend ? { backend } : {}) };
}

type ConfigRead = { read: boolean; config?: ForgeConfig };

async function readConfig(file: string): Promise<ConfigRead> {
  // Git administrative directories contain no project working files.
  if (path.resolve(file).includes(`${path.sep}.git${path.sep}`)) return { read: false };
  try {
    const { readFileSync } = await import("node:fs");
    return { read: true, config: parseForgeConfig(readFileSync(file, "utf8")) };
  } catch (err) {
    // Only a missing file falls through to the shared config. An existing but
    // unreadable local file stays authoritative and fails closed instead.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return { read: true };
    const { lstatSync } = await import("node:fs");
    try {
      // readFileSync reports ENOENT for a dangling symlink too; lstat does not.
      lstatSync(file);
      return { read: true };
    } catch (lstatErr) {
      return { read: (lstatErr as NodeJS.ErrnoException).code !== "ENOENT" };
    }
  }
}

async function isLinkedWorktree(repoRoot: string): Promise<boolean> {
  try {
    const { statSync } = await import("node:fs");
    // A linked worktree has a `.git` file; a main checkout has a directory.
    // Keeping the shared probe on this arm avoids changing ordinary detection.
    return statSync(path.join(repoRoot, ".git")).isFile();
  } catch {
    return false;
  }
}

async function gitOutput(
  execFn: typeof execp,
  cwd: string,
  command: string,
  timeoutMs: number,
  argv?: string[],
): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${command} timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  try {
    const { stdout } = await Promise.race([
      execFn(argv ? "git" : command, {
        cwd,
        maxBuffer: 8 * 1024,
        timeout: timeoutMs,
        ...(argv ? { argv } : {}),
      }),
      deadline,
    ]);
    return stdout.trim();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A linked worktree has no working files in the common git directory. Its
 * shared config therefore belongs to the parent of that directory, never to
 * the common directory or a worktree's administrative directory.
 */
async function sharedConfig(
  repoRoot: string,
  execFn: typeof execp,
  timeoutMs: number,
): Promise<ForgeConfig | undefined> {
  try {
    const common = await gitOutput(
      execFn,
      repoRoot,
      "git rev-parse --path-format=absolute --git-common-dir",
      timeoutMs,
    );
    if (!common) return undefined;
    const commonDir = path.resolve(repoRoot, common);
    const bare = await gitOutput(
      execFn,
      repoRoot,
      "git rev-parse --is-bare-repository",
      timeoutMs,
      ["--git-dir", commonDir, "rev-parse", "--is-bare-repository"],
    );
    if (bare !== "false") return undefined;
    const mainRoot = path.dirname(commonDir);
    const worktrees = `${path.sep}.git${path.sep}worktrees${path.sep}`;
    if (
      mainRoot === commonDir ||
      mainRoot.startsWith(`${commonDir}${path.sep}`) ||
      path.basename(mainRoot) === ".git" ||
      mainRoot.includes(worktrees) ||
      mainRoot.endsWith(`${path.sep}.git${path.sep}worktrees`)
    ) {
      return undefined;
    }
    return (await readConfig(path.join(mainRoot, ".pi", "forge"))).config;
  } catch {
    return undefined;
  }
}

/**
 * Read the injected config, the worktree-local file, or the main checkout's
 * shared file in that order. A present local file is authoritative even when
 * it is malformed or unreadable; only an absent local file falls through.
 */
export async function readForgeConfig(
  repoRoot: string,
  execFn: typeof execp,
  timeoutMs: number,
  injected?: string,
): Promise<ForgeConfig | undefined> {
  if (injected !== undefined) return parseForgeConfig(injected);
  const local = await readConfig(path.join(repoRoot, ".pi", "forge"));
  if (local.read) return local.config;
  if (!(await isLinkedWorktree(repoRoot))) return undefined;
  return sharedConfig(repoRoot, execFn, timeoutMs);
}

/** Whether Git's effective configuration can redirect a deletion away from its lexical cwd. */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Word } from "./write-fence-bash-lex.ts";

const CONFIG_ENV = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "HOME", "XDG_CONFIG_HOME"] as const;
const LOCATION_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_COMMON_DIR",
] as const;

export const GIT_ENV_NAMES = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "HOME",
  "XDG_CONFIG_HOME",
]);

/** Literal Git-related values from the child's initial environment. */
export function gitEnvFrom(env: NodeJS.ProcessEnv = {}): Record<string, Word> {
  const out: Record<string, Word> = {};
  for (const name of GIT_ENV_NAMES) {
    const value = env[name];
    if (value !== undefined) out[name] = { text: value, dyn: false, glob: false };
  }
  return out;
}

function repositoryAt(base: string): boolean {
  let current = base;
  for (;;) {
    if (existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * `core.worktree` can make Git clean or remove relative to a directory other than the one the
 * command named. Ask Git rather than parsing config files: includes and global config have the
 * same effect. No repository means no redirect to discover; an unreadable answer is fail-closed.
 */
export function hasCoreWorktreeRedirect(
  cwd: Word | undefined,
  dir: string,
  env: Record<string, Word> = {},
): boolean {
  if (cwd !== undefined && (cwd.dyn || cwd.glob || cwd.text === "")) return true;
  const base = cwd === undefined ? path.resolve(dir) : path.resolve(dir, cwd.text);
  if (!repositoryAt(base)) return false;
  const childEnv = { ...process.env };
  for (const name of LOCATION_ENV) delete childEnv[name];
  for (const name of CONFIG_ENV) {
    const word = env[name];
    if (word === undefined) continue;
    if (word.dyn || word.glob || word.text === "") return true;
    childEnv[name] = word.text;
  }
  try {
    execFileSync("git", ["config", "--get", "core.worktree"], {
      cwd: base,
      env: childEnv,
      encoding: "utf8",
      timeout: 1000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  } catch (err) {
    // git config --get uses 1 for an unset key; every other answer is not proof of absence.
    return (err as { status?: unknown }).status !== 1;
  }
}

/**
 * lean-project-home — the directory `projectCommandEnv` gives a project command as `HOME` (#2800): made once
 * per process under the temp root, named with the process id, removed when the process exits, and re-made if
 * a command removed it.
 *
 * Removal at exit never decides how the process ends: a home that cannot be removed (a command left a
 * read-only directory in it) is left on disk. So is every home of a process that was killed. The next start
 * of any process sweeps them: a home whose named process is gone belongs to a run that has ended, so it is
 * removed — at most {@link SWEEP_MAX} removed per start (a home that could not be removed does not count),
 * only directories of this account, never a home of a process alive in this pid namespace. A reused process
 * id keeps a stale home until that process ends too. A process in another pid namespace that shares this
 * TMPDIR looks gone from here and can lose its home: such a process needs a TMPDIR of its own.
 */
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { recordDriverWorktreeCleanup } from "./worktree-deletion-audit.ts";

export const PROJECT_HOME_PREFIX = "pi-rukas-project-home-";
/** How many stale homes one start removes; the rest wait for the next. A count, not a clock. */
export const SWEEP_MAX = 16;

/**
 * The git settings a project's own repositories may still need from the operator's global config. Not
 * `safe.directory`: those entries are the operator's trust decisions about their own repositories, and a
 * project command has no need of them (a repository of the same account is not an ownership mismatch).
 */
const GIT_KEPT = ["user.name", "user.email", "init.defaultBranch"] as const;

let made: { home: string; forge: string } | undefined;

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as { code?: unknown }).code === "ESRCH";
  }
}

/** Remove up to {@link SWEEP_MAX} homes left by processes that are gone. Never throws. */
export function sweepStaleHomes(dir: string = tmpdir()): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  let swept = 0;
  for (const name of names) {
    if (swept >= SWEEP_MAX) return;
    const pid = Number(new RegExp(`^${PROJECT_HOME_PREFIX}(\\d+)-`).exec(name)?.[1] ?? Number.NaN);
    if (!Number.isInteger(pid) || pid === process.pid || !processGone(pid)) continue;
    const full = path.join(dir, name);
    try {
      const st = lstatSync(full);
      if (!st.isDirectory() || st.uid !== process.getuid?.()) continue;
      recordDriverWorktreeCleanup({ command: "lean-project-home.ts", target: full });
      rmSync(full, { recursive: true, force: true });
      swept++;
    } catch {
      // Left for a later start.
    }
  }
}

/** Copy the kept git settings, every value of each, from the operator's global config. */
function carryGitSettings(base: NodeJS.ProcessEnv, gitconfig: string): void {
  for (const key of GIT_KEPT) {
    const read = spawnSync("git", ["config", "--global", "--get-all", key], {
      env: base,
      encoding: "utf8",
    });
    const values = read.status === 0 ? read.stdout.split("\n").filter((v) => v !== "") : [];
    for (const value of values)
      spawnSync("git", ["config", "--file", gitconfig, "--add", key, value], { env: base });
  }
}

/** The process's project home and its empty forge config root. */
export function projectHome(base: NodeJS.ProcessEnv): { home: string; forge: string } {
  if (made !== undefined && existsSync(made.forge)) return made;
  if (made === undefined) sweepStaleHomes();
  const home = mkdtempSync(path.join(tmpdir(), `${PROJECT_HOME_PREFIX}${String(process.pid)}-`));
  const forge = path.join(home, "forge-config");
  mkdirSync(forge);
  mkdirSync(path.join(home, ".config"));
  carryGitSettings(base, path.join(home, ".gitconfig"));
  process.once("exit", () => {
    try {
      recordDriverWorktreeCleanup({ command: "lean-project-home.ts", target: home });
      rmSync(home, { recursive: true, force: true });
    } catch {
      // Left on disk; the next start's sweep removes it once this process is gone.
    }
  });
  made = { home, forge };
  return made;
}

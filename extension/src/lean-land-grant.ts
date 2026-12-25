/**
 * lean-land-grant — whether the lean run's record is one the repository ships (#2676).
 *
 * The merge permission this module once read (the caller's `--merge`, `.pi/work.json` `autoMerge`, the
 * project's prose) decided landing, and landing now refuses on every path (`lean/land.ts`), so it is gone.
 * What is left is {@link recordIsTracked}, which the caller-verify route asks: a repository-shipped record
 * holds the project's test commands, not a caller's.
 */
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { execp } from "./exec.ts";
import { leanStateFile } from "./lean/state.ts";
import { LOCAL_GIT_TIMEOUT_MS } from "./review-patch-identity.ts";

/** The run a record belongs to: the repository and the issue. */
type Ctx = { repoRoot: string; issue: number };

async function git(cwd: string, argv: string[]): Promise<string> {
  try {
    const opts = { argv, cwd, timeout: LOCAL_GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024 };
    return (await execp("git", opts)).stdout;
  } catch (err) {
    // Not git's own words: they name this host's paths.
    const { code } = err as { code?: unknown };
    throw Object.assign(new Error(`git ${argv[0]} failed (exit ${String(code)})`), { code });
  }
}

function underGit(dir: string): boolean {
  if (lstatSync(path.join(dir, ".git"), { throwIfNoEntry: false }) !== undefined) return true;
  const up = path.dirname(dir);
  return up !== dir && underGit(up);
}

/** Did the repository ship this run's record? Then what it stores is the project's word, not a caller's. */
export async function recordIsTracked({
  repoRoot,
  issue,
}: Pick<Ctx, "repoRoot" | "issue">): Promise<boolean> {
  let file: string;
  try {
    file = realpathSync(leanStateFile(repoRoot, issue));
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return false;
    throw err;
  }
  // Asked where the file really is, so a linked directory or a submodule answers for itself.
  const dir = path.dirname(file);
  try {
    return (await git(dir, ["ls-files", "-z", "--", path.basename(file)])) !== "";
  } catch (err) {
    // 128 is git's answer for "no repository" and for a broken one; only the first has no `.git` above it.
    if ((err as { code?: unknown }).code === 128 && !underGit(dir)) return false;
    throw err;
  }
}

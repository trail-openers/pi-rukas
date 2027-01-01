/** Resolve the git common dir used by the /plan path placeholder fold. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/** Best-effort: an unreadable git dir means no second spelling to fold. */
export async function resolvePlanGitCommonDir(repoRoot: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileP(
      "git",
      ["-C", repoRoot, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { timeout: 10_000 },
    );
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

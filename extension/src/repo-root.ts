/**
 * repo-root — the repository root for a session directory.
 *
 * Callers pass `ctx.cwd` (the session's directory, first-class Pi API), never
 * `process.cwd()` — those diverge whenever Pi was launched from elsewhere, and
 * the divergence silently retargets state at the wrong repo.
 */
import { execp } from "./exec.ts";

/** Resolve the repository root for a session directory. */
export async function resolveRepoRoot(cwd: string): Promise<string> {
  try {
    const { stdout } = await execp("git rev-parse --show-toplevel", { cwd });
    return stdout.trim();
  } catch {
    return cwd;
  }
}

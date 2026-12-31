/** forge-remote — the git remote read used by forge detection. */
import type { execp } from "./exec.ts";

export interface ForgeRemote {
  remote: string;
  url: string;
}

/**
 * Resolve which remote to use: `origin` → `upstream` → first remote.
 *
 * Returns `{ remote, url }` or `undefined` if no remotes exist.
 */
export async function resolveRemote(
  execFn: typeof execp,
  cwd: string,
  timeoutMs: number,
): Promise<ForgeRemote | undefined> {
  // The timeout is passed to the exec AND raced here: an exec that ignores
  // it (or never settles) still cannot outlive the bound (#962).
  const git = (cmd: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${cmd} timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    });
    return Promise.race([
      execFn(cmd, { cwd, maxBuffer: 64 * 1024, timeout: timeoutMs }),
      deadline,
    ]).finally(() => clearTimeout(timer));
  };
  const urlOf = async (name: string): Promise<string | undefined> => {
    try {
      const { stdout } = await git(`git config --get remote.${name}.url`);
      const url = stdout.trim();
      return url || undefined;
    } catch {
      return undefined;
    }
  };
  for (const name of ["origin", "upstream"]) {
    const url = await urlOf(name);
    if (url) return { remote: name, url };
  }
  // Fall back to the first remote in `git remote` order.
  try {
    const { stdout } = await git("git remote");
    const first = stdout.trim().split("\n")[0]?.trim();
    if (first) {
      const url = await urlOf(first);
      if (url) return { remote: first, url };
    }
  } catch {
    /* no remotes at all */
  }
  return undefined;
}

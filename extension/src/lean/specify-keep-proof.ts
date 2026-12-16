/**
 * lean/specify-keep-proof — the write-back's byte proof, as one batched read of the INDEX.
 *
 * `lean/specify-preserv.ts` checks the keep's paths out of the keep commit and removes the paths the
 * kept visit deleted; this is the verdict on whether that happened. A restored path git does not
 * track is a `checkout` that wrote nothing (a checkout stages what it writes, so presence in the
 * index IS the bytes arriving); a deleted path the index still tracks is a `git rm` that missed, and
 * the fold would re-commit it as a restoration.
 *
 * One `ls-files -z` read, never a process per path, and no working-tree status read: a restored
 * path arrives through a `checkout` that stages what it writes, and a deletion through the
 * `rm --cached`/unlink pair in the write-back — a status read of paths whose index half that
 * function just wrote tells the index proof nothing it does not already carry, and costs a
 * whole-tree scan per write-back.
 *
 * `undefined` when the read git refused leaves the proof unknowable — never an empty list standing
 * in for an unread tree. The caller owns the error.
 */
import type { ExecFn } from "../worktree.ts";
import { gitQuiet } from "./specify-reset.ts";

/** The paths the write-back failed to prove: a `restore` path absent from the index, or a
 *  `deletePaths` path still tracked by it. `undefined` when the index could not be read at all. */
export async function keepProof(
  exec: ExecFn,
  wt: string,
  keep: Map<string, string>,
  restore: string[],
  deletePaths: string[],
  env: NodeJS.ProcessEnv,
): Promise<string[] | undefined> {
  const indexed = await gitQuiet(exec, wt, ["ls-files", "-z"], {
    env,
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (indexed === undefined) return undefined;
  const tracked = new Set(indexed.stdout.split("\0").filter((p) => p !== ""));
  const missing: string[] = [];
  for (const p of restore) {
    // A path the keep does not even hold could never have been restored honestly; a path the index
    // does not track is a checkout that wrote nothing.
    if (!keep.has(p) || !tracked.has(p)) missing.push(p);
  }
  for (const p of deletePaths) {
    if (tracked.has(p)) missing.push(p);
  }
  return missing;
}

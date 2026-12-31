/** Durable, out-of-band copies of interrupted independent-attempt snapshots.
 *
 * The scratch directories are deterministic and a restarted visit may reuse them. A snapshot is
 * therefore laid into a fresh sibling directory before an aborted visit returns; its cleanup is
 * skipped so an old handler cannot remove a restarted visit's paths. The sidecar records deletions,
 * which have no file to leave behind. The files themselves retain their bytes
 * and executable modes, so the directory can be applied to the same base again.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type AttemptSnapshot, lay } from "./lean-direct-attempts-tree.ts";

export interface AttemptToPreserve {
  n: number;
  dir: string;
  snapshot: AttemptSnapshot;
}

/** Preserve every non-empty captured snapshot, returning the new snapshot directories. */
export function preserveAttemptSnapshots(
  attempts: readonly AttemptToPreserve[],
  parent: string,
  issue: number,
): string[] {
  const preserved: string[] = [];
  for (const attempt of attempts) {
    if (attempt.snapshot.size === 0) continue;
    const dir = mkdtempSync(
      path.join(parent, `lean-${String(issue)}-attempt-${String(attempt.n)}-snapshot-`),
    );
    const paths = [...attempt.snapshot.keys()];
    lay(attempt.snapshot, dir, paths);
    writeFileSync(
      `${dir}.json`,
      JSON.stringify(
        paths.map((rel) => ({ path: rel, deleted: attempt.snapshot.get(rel) === null })),
      ),
    );
    preserved.push(dir);
  }
  return preserved;
}

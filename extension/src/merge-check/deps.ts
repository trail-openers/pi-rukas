import { lstatSync } from "node:fs";
import path from "node:path";
import { execp } from "../exec.ts";
import type { ReviewDeps } from "../lean/review-args.ts";

// The proof helpers read only exec here; the remaining ReviewDeps belong to a lean run.
export const proofDeps = { exec: execp } as ReviewDeps;

/** A child may name any path; one inside a git dir would let its bytes configure the driver's git. */
export const insideGitDir = (rel: string): boolean => /(?:^|[\\/])\.git(?:[\\/]|$)/i.test(rel);

/**
 * Whether a child's file may be laid at `rel` in a fresh clone: no link on the way, which the reviewed
 * branch could point into the git dir or out of the tree, and nothing there yet.
 */
export function layable(root: string, rel: string): boolean {
  if (path.isAbsolute(rel) || insideGitDir(rel)) return false;
  const parts = path.normalize(rel).split(path.sep);
  if (parts.includes("..")) return false;
  let at = root;
  for (const [i, part] of parts.entries()) {
    at = path.join(at, part);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (stat === undefined) return true;
    if (i === parts.length - 1 || !stat.isDirectory()) return false;
  }
  return false;
}

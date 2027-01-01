import { copyFileSync, existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { execp } from "../exec.ts";
import { insideGitDir } from "../lean-direct-proof-review-checks.ts";
import type { ReviewDeps } from "../lean/review-args.ts";
import { recordWorktreeDeletion } from "../worktree-deletion-audit.ts";

/** Where a reviewer puts its checks; nothing below it belongs to a change. */
export const CHECK_DIR = "merge-check-proofs";

// The proof helpers read only exec here; the remaining ReviewDeps belong to a lean run.
export const proofDeps = { exec: execp } as ReviewDeps;

/**
 * The clone that `openScratch` copies from also names the project's worktree setup, and the driver runs it.
 * It has to be the caller's: the reviewed branch may bring its own.
 */
export function trustSetup(source: string, repoRoot: string): void {
  const rel = path.join(".pi", "worktree-setup");
  const target = path.join(source, ".pi");
  recordWorktreeDeletion({
    repoRoot,
    role: "driver",
    command: "merge-check/deps.ts",
    target,
    verdict: "allowed",
  });
  rmSync(target, { recursive: true, force: true });
  if (existsSync(path.join(repoRoot, rel))) {
    mkdirSync(path.join(source, ".pi"));
    copyFileSync(path.join(repoRoot, rel), path.join(source, rel));
  }
}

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

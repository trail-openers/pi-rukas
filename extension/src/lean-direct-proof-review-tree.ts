/**
 * lean-direct-proof-review-tree — the git facts the proof review guards: the head it reviewed, read
 * everywhere it can move.
 *
 * The scratch tree shares the run repo's refs and its remotes, so the reviewer child or a check it
 * names can move the run's branch without touching the run's worktree. The step therefore reads the
 * branch at every place it lives — origin itself, the remote-tracking ref, the local branch, the run
 * worktree's HEAD — before the child runs and again after the child and after the checks. Any
 * difference is "the head moved", and the step never reports `done` over a head it did not review.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkPathProblem } from "./lean-direct-proof-review-checks.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { removeWorktree } from "./lean/review-tree.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import { traceWarn } from "./trace.ts";
import { provisionWorktree } from "./worktree-provision.ts";

/** Where the branch lives, as one comparable string; an unreadable place reads as `?`. */
export async function headSnapshot(
  deps: ReviewDeps,
  repoRoot: string,
  issue: number,
  branch: string,
): Promise<string> {
  const read = async (cwd: string, argv: string[]): Promise<string> =>
    (await gitQuiet(deps.exec, cwd, argv))?.stdout.trim().split(/\s/)[0] ?? "?";
  return [
    `origin=${await read(repoRoot, ["ls-remote", "origin", `refs/heads/${branch}`])}`,
    `tracking=${await read(repoRoot, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}`])}`,
    `local=${await read(repoRoot, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`])}`,
    `worktree=${await read(specifyWorktreePath(repoRoot, issue), ["rev-parse", "HEAD"])}`,
  ].join(" ");
}

/**
 * Make (or remake) a scratch tree detached at `ref`, provisioned the way the review fixer's tree is
 * (`provisionWorktree`: the project's linked dependencies), so a check that imports the project can
 * resolve it. `false` when git could not make it.
 */
export async function openScratch(
  deps: ReviewDeps,
  repoRoot: string,
  wt: string,
  ref: string,
): Promise<boolean> {
  if (existsSync(wt)) await removeWorktree(deps, repoRoot, wt);
  const made = await gitQuiet(deps.exec, repoRoot, ["worktree", "add", "--detach", wt, ref]);
  if (made === undefined) return false;
  const provision = await provisionWorktree(deps.exec, repoRoot, wt);
  if (provision.problem !== undefined) traceWarn(`lean proof review: ${provision.problem}`);
  return true;
}

/** The named check files' bytes, read only where each is a regular file inside `root`. */
export function readChecks(root: string, rels: readonly string[]): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (const rel of rels)
    if (checkPathProblem(root, rel) === undefined)
      out.set(rel, readFileSync(path.resolve(root, rel)));
  return out;
}

/**
 * Put `wt` at `ref` exactly as committed — reset, then `git clean -fdx`, so nothing the reviewer
 * left (an untracked helper, a conftest, an ignored build output) shapes a run — re-provision what
 * the clean removed, and lay the named checks back. A check is written only where its directory
 * resolves inside the tree, so a provisioned link cannot carry a write out of it. `false` when git
 * could not put the tree back.
 */
export async function layChecks(
  deps: ReviewDeps,
  repoRoot: string,
  wt: string,
  ref: string,
  checks: ReadonlyMap<string, Buffer>,
): Promise<boolean> {
  if ((await gitQuiet(deps.exec, wt, ["reset", "-q", "--hard", ref])) === undefined) return false;
  if ((await gitQuiet(deps.exec, wt, ["clean", "-q", "-fdx"])) === undefined) return false;
  const provision = await provisionWorktree(deps.exec, repoRoot, wt);
  if (provision.problem !== undefined) traceWarn(`lean proof review: ${provision.problem}`);
  const top = realpathSync(wt);
  for (const [rel, bytes] of checks) {
    const abs = path.resolve(wt, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    const dir = realpathSync(path.dirname(abs));
    if (dir !== top && !dir.startsWith(`${top}${path.sep}`)) continue;
    writeFileSync(abs, bytes);
  }
  return true;
}

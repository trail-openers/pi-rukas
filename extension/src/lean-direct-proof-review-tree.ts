/**
 * lean-direct-proof-review-tree — the proof review's scratch trees, and the refs it guards.
 *
 * A scratch tree is a LOCAL CLONE of the run repo (`--shared`, so no object is copied) detached at
 * one commit, with its `origin` removed: a child or a check working in it moves only the clone's own
 * refs and has no remote to push to. Nothing stops a process from naming the run repo by its path, so
 * the step also snapshots EVERY ref of the run repo, origin's heads and the run worktree's HEAD before
 * the child runs and compares after the child and after the checks: any difference is incomplete,
 * and the step never reports `done` over a repo that changed under it.
 */
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkPathProblem } from "./lean-direct-proof-review-checks.ts";
import { provisionWorktree } from "./lean-project-provision.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import { traceWarn } from "./trace.ts";
import { worktreePath } from "./worktree.ts";

/** Every ref of the run repo, origin's heads, and the run worktree's HEAD: name -> object. */
export async function refsSnapshot(
  deps: ReviewDeps,
  repoRoot: string,
  issue: number,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const lines = async (cwd: string, argv: string[]): Promise<string[]> =>
    ((await gitQuiet(deps.exec, cwd, argv))?.stdout ?? "?").split("\n").filter((l) => l !== "");
  for (const l of await lines(repoRoot, ["for-each-ref", "--format=%(objectname) %(refname)"])) {
    const [sha, name] = l.split(" ");
    out.set(`local ${name ?? "?"}`, sha ?? "?");
  }
  for (const l of await lines(repoRoot, ["ls-remote", "origin"])) {
    const [sha, name] = l.split("\t");
    out.set(`origin ${name ?? "?"}`, sha ?? "?");
  }
  const wt = await lines(specifyWorktreePath(repoRoot, issue), ["rev-parse", "HEAD"]);
  out.set("worktree HEAD", wt[0] ?? "?");
  return out;
}

/** What moved between two snapshots, or `undefined`: the run's branch first, then any other ref. */
export function refsMoved(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  branch: string,
): string | undefined {
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (k) => before.get(k) !== after.get(k),
  );
  if (changed.length === 0) return undefined;
  const say = (k: string) =>
    `${k} ${(before.get(k) ?? "absent").slice(0, 12)} -> ${(after.get(k) ?? "absent").slice(0, 12)}`;
  const own = [
    `local refs/heads/${branch}`,
    `local refs/remotes/origin/${branch}`,
    `origin refs/heads/${branch}`,
    "worktree HEAD",
  ];
  const head = changed.filter((k) => own.includes(k));
  const list = (ks: string[]) => ks.slice(0, 5).map(say).join(", ");
  return head.length > 0
    ? `the head moved (${list(head)})`
    : `a ref of the run repo moved (${list(changed)})`;
}

/**
 * Make (or remake) a scratch tree at `dir`: a shared local clone of the run repo detached at `ref`,
 * its `origin` removed, provisioned the way the review fixer's tree is (`provisionWorktree`: the
 * project's linked dependencies) so a check that imports the project can resolve it. `false` when git
 * could not make it.
 */
export async function openScratch(
  deps: ReviewDeps,
  repoRoot: string,
  dir: string,
  ref: string,
): Promise<boolean> {
  rmSync(dir, { recursive: true, force: true });
  const steps: [string, string[]][] = [
    [repoRoot, ["clone", "-q", "--shared", "--no-checkout", repoRoot, dir]],
    [dir, ["checkout", "-q", "--detach", ref]],
    [dir, ["remote", "remove", "origin"]],
  ];
  for (const [cwd, argv] of steps)
    if ((await gitQuiet(deps.exec, cwd, argv)) === undefined) return false;
  const provision = await provisionWorktree(deps.exec, repoRoot, dir);
  if (provision.problem !== undefined) traceWarn(`lean proof review: ${provision.problem}`);
  return true;
}

/** Remove a scratch tree; it is a plain directory, registered nowhere. */
export function closeScratch(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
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

/**
 * Whether `rel` names a file git tracks at any of `refs`: such a path is a source or an existing
 * test, never a check, and laying the reviewer's copy over it would run the checks on bytes no commit
 * holds.
 */
export async function trackedAt(
  deps: ReviewDeps,
  dir: string,
  refs: readonly string[],
  rel: string,
): Promise<boolean> {
  const spec = path.posix.normalize(rel.split(path.sep).join("/"));
  for (const ref of refs)
    if ((await gitQuiet(deps.exec, dir, ["cat-file", "-e", `${ref}:${spec}`])) !== undefined)
      return true;
  return false;
}

/**
 * Remove the scratch trees an earlier attempt of this issue's review left — a crash or a kill skips
 * the step's `finally` — named `lean-<issue>-proof-<stamp>` (and `-base`) with a stamp older than
 * this step's. A tree an older release registered as a worktree is unregistered first.
 */
export async function sweepScratch(
  deps: ReviewDeps,
  repoRoot: string,
  issue: number,
  stamp: number,
): Promise<void> {
  const parent = path.dirname(worktreePath(repoRoot, "x"));
  const shape = new RegExp(`^lean-${String(issue)}-proof-(\\d+)(?:-base)?$`);
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  let swept = false;
  for (const name of names) {
    const m = shape.exec(name);
    if (m === null || Number(m[1]) >= stamp) continue;
    const dir = path.join(parent, name);
    await gitQuiet(deps.exec, repoRoot, ["worktree", "remove", "--force", dir]);
    rmSync(dir, { recursive: true, force: true });
    swept = true;
  }
  if (swept) await gitQuiet(deps.exec, repoRoot, ["worktree", "prune"]);
}

/**
 * lean-direct-proof-review-tree — the proof review's scratch trees, and the refs it guards.
 *
 * A scratch tree is a LOCAL CLONE of the run repo (`--shared`, so no object is copied) detached at
 * one commit, with its `origin` removed: a child or a check working in it moves only the clone's own
 * refs and has no remote to push to. Nothing stops a process from naming the run repo by its path, so
 * the step snapshots the refs the review DEPENDS on before the child runs and compares after the
 * child and after the checks: the run's own branch (locally, on origin, and tracked), the frozen
 * base's branch, `refs/stash` and the run worktree's HEAD. A moved dependent ref is incomplete, and
 * the step never reports `done` over a repo that changed under it. The whole repo is never compared:
 * a shared clone sees every sibling lane's branch, every release tag and every fetch inside a
 * bracket that spans hours, and a review that found nothing wrong keeps its verdict over noise it
 * does not read. A ref the snapshot cannot even read is incomplete too — fail-closed, never a pass.
 */
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { removeScratchCell } from "./lean-direct-attempts-copy.ts";
import { checkPathProblem } from "./lean-direct-proof-review-checks.ts";
import { provisionWorktree } from "./lean-project-provision.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import { traceWarn } from "./trace.ts";
import { linkShareableDeps } from "./worktree-provision.ts";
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
  // The remote-tracking copies of a run's own refs only: `for-each-ref` already read every ref the
  // clone holds — every tracking ref included — and a base ref the clone has never fetched has no
  // local copy to watch. The `origin` set is one non-fetching `ls-remote` reading, asked once per
  // bracket; this loop adds no read and invents no key.
  const wt = await lines(specifyWorktreePath(repoRoot, issue), ["rev-parse", "HEAD"]);
  out.set("worktree HEAD", wt[0] ?? "?");
  return out;
}

/**
 * Whether a check may use git's `file` transport, which a test needs to make a repository of its own
 * and push to it. Only when every remote of the run repo is on another host: a remote that is a local
 * path would be within the check's reach by that same transport. No remote read is no.
 */
export async function fileTransportIsSafe(deps: ReviewDeps, repoRoot: string): Promise<boolean> {
  const read = await gitQuiet(deps.exec, repoRoot, ["remote", "-v"]);
  const urls = (read?.stdout ?? "")
    .split("\n")
    .flatMap((l) => l.match(/\t(.+) \(\w+\)/)?.[1] ?? []);
  const scpLike = (url: string) => !/:\/\/|::/.test(url) && /^[^/]+:/.test(url);
  return urls.length > 0 && urls.every((u) => /^(?:https?|ssh|git):\/\//i.test(u) || scpLike(u));
}

/**
 * The keys a review depends on, as the one rule every ref-compare site takes:
 * the run's own branch locally, on origin and tracked, `refs/stash` and the run worktree's HEAD.
 * Every other ref is noise, the base branch included: the checks are judged at the run's frozen base
 * commit, and other merges move that branch all the time.
 */
export function dependentRefKeys(branch: string): Set<string> {
  return new Set([
    `local refs/heads/${branch}`,
    `local refs/remotes/origin/${branch}`,
    `origin refs/heads/${branch}`,
    "local refs/stash",
    "worktree HEAD",
  ]);
}

/** The head's own keys, of the dependent set: their move is the head moving, not any other ref. */
const headKeys = (branch: string): readonly string[] => [
  `local refs/heads/${branch}`,
  `local refs/remotes/origin/${branch}`,
  `origin refs/heads/${branch}`,
  "worktree HEAD",
];

/**
 * What moved between two snapshots within `watched`, or `undefined`: the head first, then any other
 * dependent ref, and each sentence lists ONLY the keys of its own category — a head move never
 * drags an unrelated base-ref clause along. A key no snapshot could read is `?`, and a `?` on a
 * watched key is a move — a ref the guard cannot read cannot clear the review. `watched` is
 * required: a compare site never silently decides for itself what the run depends on.
 */
export function refsMoved(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  branch: string,
  watched: ReadonlySet<string>,
): string | undefined {
  const changed = [...watched].filter((k) => before.get(k) !== after.get(k));
  if (changed.length === 0) return undefined;
  const say = (k: string) =>
    `${k} ${(before.get(k) ?? "absent").slice(0, 12)} -> ${(after.get(k) ?? "absent").slice(0, 12)}`;
  const head = headKeys(branch);
  const inHead = (k: string): boolean => head.includes(k);
  const list = (ks: string[]) => ks.slice(0, 5).map(say).join(", ");
  return changed.some(inHead)
    ? `the head moved (${list(changed.filter(inHead))})`
    : `a ref of the run repo moved (${list(changed.filter((k) => !inHead(k)))})`;
}

/** The private clone a scratch tree is a worktree of. */
const mainOf = (dir: string): string => `${dir}.main`;

/**
 * Make (or remake) a scratch tree at `dir`: a worktree, detached at `ref`, of a shared local clone of
 * `from` that nothing else uses, its `origin` removed. The clone carries links to the dependencies of
 * `setupRoot`, because a project's `.pi/worktree-setup` finds them in the checkout its worktree belongs
 * to; the tree itself is provisioned like the review fixer's (`provisionWorktree`), so a check that
 * imports the project can resolve it. `false` when git could not make it.
 */
export async function openScratch(
  deps: Pick<ReviewDeps, "exec">,
  from: string,
  dir: string,
  ref: string,
  setupRoot: string = from,
): Promise<boolean> {
  closeScratch(dir);
  const main = mainOf(dir);
  const steps: [string, string[]][] = [
    [from, ["clone", "-q", "--shared", "--no-checkout", from, main]],
    [main, ["checkout", "-q", "--detach", ref]],
    [main, ["remote", "remove", "origin"]],
    [main, ["worktree", "add", "-q", "--detach", dir, ref]],
  ];
  for (const [cwd, argv] of steps)
    if ((await gitQuiet(deps.exec, cwd, argv)) === undefined) {
      traceWarn(`scratch tree: git ${argv[0] ?? ""} failed at ${ref}`);
      return false;
    }
  const links = await linkShareableDeps(deps.exec, setupRoot, main);
  const setup = await provisionWorktree(deps.exec, setupRoot, dir);
  for (const { problem } of [links, setup])
    if (problem !== undefined) traceWarn(`scratch tree: ${problem}`);
  return true;
}

/**
 * Make one provisioned scratch tree for a caller that will copy it into isolated cells.
 * The worktree is required even though the cells are copies: existing setup hooks locate the
 * main checkout through `--git-common-dir`, which is not the clone's own `.git` directory.
 */
export async function openScratchClone(
  deps: Pick<ReviewDeps, "exec">,
  from: string,
  dir: string,
  ref: string,
  setupRoot: string = from,
  signal?: AbortSignal,
): Promise<boolean> {
  await removeScratchCell(dir, signal);
  await removeScratchCell(mainOf(dir), signal);
  const main = mainOf(dir);
  const steps: [string, string[]][] = [
    [from, ["clone", "-q", "--shared", "--no-checkout", from, main]],
    [main, ["checkout", "-q", "--detach", ref]],
    [main, ["remote", "remove", "origin"]],
    [main, ["worktree", "add", "-q", "--detach", dir, ref]],
  ];
  for (const [cwd, argv] of steps)
    if ((await gitQuiet(deps.exec, cwd, argv)) === undefined) {
      traceWarn(`scratch clone: git ${argv[0] ?? ""} failed at ${ref}`);
      return false;
    }
  const links = await linkShareableDeps(deps.exec, setupRoot, main);
  const setup = await provisionWorktree(deps.exec, setupRoot, dir);
  for (const { problem } of [links, setup])
    if (problem !== undefined) traceWarn(`scratch clone: ${problem}`);
  return true;
}

/** Remove a scratch tree and its private clone; neither is registered anywhere else. */
export function closeScratch(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  rmSync(mainOf(dir), { recursive: true, force: true });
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
 * Open `wt` anew at `ref` and lay the named checks in it. Nothing the reviewer left (an untracked
 * helper, a conftest, an ignored build output) shapes a run, and git never runs in a tree a child
 * could write to: its git dir may name programs. A check is written only where its directory
 * resolves inside the tree, so a provisioned link cannot carry a write out of it. `false` when git
 * could not make the tree.
 */
export async function layChecks(
  deps: ReviewDeps,
  repoRoot: string,
  wt: string,
  ref: string,
  checks: ReadonlyMap<string, Buffer>,
): Promise<boolean> {
  if (!(await openScratch(deps, repoRoot, wt, ref))) return false;
  const top = realpathSync(wt);
  for (const [rel, bytes] of checks) {
    const abs = path.resolve(wt, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    const dir = realpathSync(path.dirname(abs));
    if (dir !== top && !dir.startsWith(`${top}${path.sep}`)) continue;
    // Never through a link the commit holds at that path: the write would land where the link points.
    rmSync(abs, { recursive: true, force: true });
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
 * the step's `finally` — named `lean-<issue>-proof-<stamp>` (and `-base`) or this step's
 * `lean-<issue>-ticket-<reviewer>-<stamp>-<round>`, with a stamp older than this step's. A tree an
 * older release registered as a worktree is unregistered first.
 */
export async function sweepScratch(
  deps: ReviewDeps,
  repoRoot: string,
  issue: number,
  stamp: number,
): Promise<void> {
  const parent = path.dirname(worktreePath(repoRoot, "x"));
  const proof = new RegExp(`^lean-${String(issue)}-proof-(\\d+)(?:-base)?(?:\\.main)?$`);
  const ticket = new RegExp(
    `^lean-${String(issue)}-ticket-(?:adversarial|lens)-(\\d+)-\\d+(?:\\.main)?$`,
  );
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  let swept = false;
  for (const name of names) {
    const proofMatch = proof.exec(name);
    const ticketMatch = ticket.exec(name);
    const at = Number(proofMatch?.[1] ?? ticketMatch?.[1]);
    if (!Number.isFinite(at) || at >= stamp) continue;
    const dir = path.join(parent, name);
    const tree = dir.replace(/\.main$/, "");
    if (!name.endsWith(".main"))
      await gitQuiet(deps.exec, repoRoot, ["worktree", "remove", "--force", tree]);
    rmSync(tree, { recursive: true, force: true });
    rmSync(`${tree}.main`, { recursive: true, force: true });
    swept = true;
  }
  if (swept) await gitQuiet(deps.exec, repoRoot, ["worktree", "prune"]);
}

/** Scratch-clone and merge the requested refs without touching the caller's worktree. */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../exec.ts";
import { closeScratch, openScratch } from "../lean-direct-proof-review-tree.ts";
import { provisionWorktree } from "../lean-project-provision.ts";
import { traceWarn } from "../trace.ts";
import type { Fact, MergeCheckInput, MergedTree } from "./types.ts";

export interface MergedTreeResult {
  fact: Fact;
  tree?: MergedTree;
}

const GIT_TIMEOUT_MS = 600_000;
/** A scratch repo's private parent, retained until its owner closes the tree. */
const scratchRoots = new Map<string, string>();
const scratchSources = new Map<string, string>();

/** The shared argv executor keeps refs and paths out of a shell. */
export async function git(
  cwd: string,
  args: readonly string[],
  exec: typeof execp = execp,
): Promise<{ stdout: string; stderr: string }> {
  return await exec("git", {
    argv: [...args],
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function errorText(err: unknown): string {
  if (typeof err !== "object" || err === null) return String(err);
  const e = err as { stdout?: unknown; stderr?: unknown; message?: unknown; code?: unknown };
  return (
    [e.stdout, e.stderr, e.message].filter((v) => typeof v === "string").join("\n") ||
    String(e.code ?? err)
  );
}

function secondsSince(start: number): number {
  return Math.round((Date.now() - start) / 100) / 10;
}

async function resolveCommit(repo: string, ref: string): Promise<string> {
  const { stdout } = await git(repo, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return stdout.trim();
}

/** Remove a tree and, when it was made here, its private parent directory too. */
export function closeScratchTree(tree: Pick<MergedTree, "scratchRepo">): void {
  const root = scratchRoots.get(tree.scratchRepo);
  scratchRoots.delete(tree.scratchRepo);
  scratchSources.delete(tree.scratchRepo);
  closeScratch(root ?? tree.scratchRepo);
}

/**
 * Open an independent, provisioned clone at `at`. The commit can exist only in
 * the merge clone, while dependencies come from the caller's repository.
 */
export async function openScratchTree(
  tree: MergedTree,
  label: string,
  at: string = tree.mergedSha,
  repoRoot: string = tree.scratchRepo,
): Promise<MergedTree> {
  const root = await mkdtemp(path.join(tmpdir(), `merge-check-${label}-`));
  const scratchRepo = path.join(root, "repo");
  const source = scratchSources.get(tree.scratchRepo) ?? tree.scratchRepo;
  let opened = false;
  try {
    if (!(await openScratch({ exec: execp }, source, scratchRepo, at)))
      throw new Error(`could not clone the ${label} scratch tree`);
    // openScratch provisions from its clone source. Provision again from the
    // caller's root: the merge clone has the commit, not the caller's dependencies.
    const provision = await provisionWorktree(execp, repoRoot, scratchRepo);
    if (provision.problem !== undefined) traceWarn(`merge-check: ${provision.problem}`);
    scratchRoots.set(scratchRepo, root);
    scratchSources.set(scratchRepo, source);
    opened = true;
    return { ...tree, scratchRepo, mergedSha: at };
  } finally {
    if (!opened) closeScratch(root);
  }
}

/** Merge head into base with git's own tree writer, then commit that exact tree. */
export async function makeMergedTree(input: MergeCheckInput): Promise<MergedTreeResult> {
  const start = Date.now();
  let stage = "resolve";
  let output = "";
  let root: string | undefined;
  let keep = false;
  try {
    const baseSha = await resolveCommit(input.repoRoot, input.base);
    const headSha = await resolveCommit(input.repoRoot, input.head);
    root = await mkdtemp(path.join(tmpdir(), "merge-check-merge-"));
    const scratchRepo = path.join(root, "repo");
    stage = "clone";
    await git(input.repoRoot, [
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      path.resolve(input.repoRoot),
      scratchRepo,
    ]);
    stage = "fetch";
    await git(scratchRepo, ["fetch", "--quiet", "origin", baseSha, headSha]);
    stage = "merge-tree";
    const merged = await git(scratchRepo, ["merge-tree", "--write-tree", baseSha, headSha]);
    output = `${merged.stdout}${merged.stderr}`;
    const treeOid = merged.stdout.trim().split(/\r?\n/)[0] ?? "";
    if (!/^[0-9a-f]{40,64}$/.test(treeOid)) {
      return {
        fact: {
          name: "merge",
          state: "unavailable",
          why: "git merge-tree returned no readable tree",
          seconds: secondsSince(start),
          detail: { output },
        },
      };
    }
    stage = "commit";
    const committed = await execp("git", {
      argv: ["commit-tree", treeOid, "-p", baseSha, "-p", headSha, "-m", "merge-check"],
      cwd: scratchRepo,
      timeout: GIT_TIMEOUT_MS,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "merge-check",
        GIT_AUTHOR_EMAIL: "merge-check@invalid",
        GIT_COMMITTER_NAME: "merge-check",
        GIT_COMMITTER_EMAIL: "merge-check@invalid",
      },
    });
    const mergedSha = committed.stdout.trim();
    stage = "checkout";
    await git(scratchRepo, ["checkout", "--quiet", "--detach", mergedSha]);
    const changed = (
      await git(scratchRepo, ["diff", "--name-only", baseSha, mergedSha, "--"])
    ).stdout
      .split(/\r?\n/)
      .filter((p) => p !== "");
    const tree: MergedTree = { scratchRepo, baseSha, headSha, mergedSha, changed };
    scratchRoots.set(scratchRepo, root);
    keep = true;
    return {
      fact: {
        name: "merge",
        state: "ok",
        why: `merged ${headSha.slice(0, 12)} into ${baseSha.slice(0, 12)}`,
        seconds: secondsSince(start),
        detail: { baseSha, headSha, mergedSha, changed, output },
      },
      tree,
    };
  } catch (err) {
    const e = err as { code?: unknown };
    const conflict = stage === "merge-tree" && e.code === 1;
    output += errorText(err);
    return {
      fact: {
        name: "merge",
        state: conflict ? "failed" : "unavailable",
        why: conflict
          ? "the refs have a merge conflict"
          : `could not prepare merged tree: ${stage}`,
        seconds: secondsSince(start),
        detail: { output },
      },
    };
  } finally {
    if (root !== undefined && !keep) closeScratch(root);
  }
}

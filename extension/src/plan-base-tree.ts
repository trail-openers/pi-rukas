/**
 * plan-base-tree — what /plan's investigators read (#1132 addendum, decision 3).
 *
 * One run, one base. `openPlanBase` fetches origin/<default> ONCE for the run
 * and checks it out as a detached worktree under the clone's git common dir
 * (never tracked). The inventory and the investigation children read that tree,
 * never the working tree, so a dirty or stale checkout cannot change the spec.
 *
 * `withPlanBase` removes the run's tree in its `finally`; `git worktree prune`
 * clears registrations whose directory has already gone. Every failure fails
 * open to the local checkout, and the run records WHY in `baseFallback`
 * (disclosed on the result), so a /plan run is never lost to git plumbing.
 * With the base probe on, name resolution tries symbolic-ref, rev-parse, then
 * the shared mainline resolver; failed probes retain bounded command evidence.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { planBaseProbeEnabled } from "./plan-base-probe-switch.ts";
import {
  checkBranchName,
  failureDetail,
  fetchBase,
  firstLine,
  gitOutput,
  resolvePlanBaseBranch,
  stderrOf,
} from "./plan-base-probe.ts";
import { trace } from "./trace.ts";
import { recordWorktreeDeletion } from "./worktree-deletion-audit.ts";

export {
  branchNameNotUsable,
  candidateName,
  checkBranchName,
  describeGitProbe,
  fetchBase,
  failureDetail,
  gitOutput,
  resolvePlanBaseBranch,
  runGitProbe,
} from "./plan-base-probe.ts";
export type { GitProbeResult, PlanBaseBranch } from "./plan-base-probe.ts";

const git = gitOutput;

/**
 * git's ref-not-found exit for `symbolic-ref`: 128 with "is not a symbolic ref"
 * (the same text a ref that exists but is not symbolic gets).
 */
function refNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === 128 &&
    /is not a symbolic ref/.test(stderrOf(err))
  );
}

/** Base trees older than this belong to a run that crashed before its `finally` (#1132). */
const STALE_BASE_MS = 24 * 60 * 60 * 1000;

/** What one /plan run reads, and how that was resolved. */
export interface PlanBase {
  /** The tree the inventory and investigators read: the base worktree, or the checkout. */
  readRoot: string;
  /** origin/<default> at the run's one fetch. Undefined when none resolved or the run fell back. */
  baseSha?: string;
  /** Why the run reads the local checkout after a failed fetch or base tree (disclosed). */
  baseFallback?: string;
  /** True only when no origin base could be resolved; later tree failures use the local checkout. */
  baseResolutionFailed?: boolean;
  /** Remove this run's base tree. Never throws. */
  release(): Promise<void>;
}

/** Why a default-branch name may not reach git, or undefined when it may. */
export async function branchNameProblem(
  repoRoot: string,
  name: string,
): Promise<string | undefined> {
  if (planBaseProbeEnabled()) {
    return checkBranchName(repoRoot, name, false);
  }
  return legacyBranchNameProblem(repoRoot, name);
}

/** The pre-probe behaviour, retained for PI_ENSEMBLE_PLAN_BASE_PROBE=0. */
async function legacyBranchNameProblem(
  repoRoot: string,
  name: string,
): Promise<string | undefined> {
  const notUsable = `default branch name ${JSON.stringify(name)} is not a usable branch name`;
  if (!name || name.startsWith("-")) return notUsable;
  try {
    await git(repoRoot, ["check-ref-format", "--branch", name], 10_000);
    return undefined;
  } catch (err) {
    if (typeof (err as { code?: unknown }).code === "number") return notUsable;
    return `branch-name check failed (${firstLine(err)})`;
  }
}

/**
 * Remove base trees a crashed run left in `baseRoot` (#1132). Best-effort and
 * traced: never throws, and never touches `keep`, this run's own tree.
 */
async function sweepStaleBases(repoRoot: string, baseRoot: string, keep: string): Promise<void> {
  const names = await fs.readdir(baseRoot).catch(() => []);
  for (const name of names) {
    const dir = path.join(baseRoot, name);
    if (dir === keep) continue;
    const stat = await fs.stat(dir).catch(() => undefined);
    if (!stat || Date.now() - stat.mtimeMs < STALE_BASE_MS) continue;
    await removeBaseTree(repoRoot, dir);
    trace(`plan-base-tree: swept a base tree left by an earlier run (${name})`);
  }
}

/** Remove one base worktree and its directory. Best-effort: never throws. */
async function removeBaseTree(repoRoot: string, dir: string): Promise<void> {
  try {
    recordWorktreeDeletion({
      repoRoot,
      role: "driver",
      command: "plan-base-tree.ts",
      target: dir,
      verdict: "allowed",
    });
  } catch {
    // Best-effort teardown: leave the tree rather than throwing or deleting
    // without its attribution record.
    return;
  }
  await git(repoRoot, ["worktree", "remove", "--force", dir], 60_000).catch(() => undefined);
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  await git(repoRoot, ["worktree", "prune"], 10_000).catch(() => undefined);
}

/** Run `fn` with this run's base, releasing the base tree however `fn` ends. */
export async function withPlanBase<T>(
  repoRoot: string,
  fn: (base: PlanBase) => Promise<T>,
): Promise<T> {
  const base = await openPlanBase(repoRoot);
  try {
    return await fn(base);
  } finally {
    await base.release();
  }
}

/**
 * Fetch origin/<default> once and build this run's base tree. The default branch
 * name is validated before it reaches git, and the fetch takes `--end-of-options`
 * so a name cannot be read as an option.
 */
export async function openPlanBase(repoRoot: string): Promise<PlanBase> {
  const local = (baseFallback?: string, baseResolutionFailed = false): PlanBase => ({
    readRoot: repoRoot,
    ...(baseFallback ? { baseFallback } : {}),
    ...(baseResolutionFailed ? { baseResolutionFailed } : {}),
    release: async () => undefined,
  });
  // PI_ENSEMBLE_PLAN_CACHE=0 (verify-loop): no origin lookup, no fetch, no tree.
  if (process.env.PI_ENSEMBLE_PLAN_CACHE === "0") return local();

  let sha: string;
  if (planBaseProbeEnabled()) {
    const resolved = await resolvePlanBaseBranch(repoRoot);
    if (!resolved.branch || !resolved.sha) {
      const reason = resolved.fallback ?? "could not resolve origin/<default>";
      trace(`plan-base-tree: ${reason} — reading the checkout`);
      return local(reason, true);
    }
    sha = resolved.sha;
  } else {
    let branch: string;
    try {
      const ref = await git(
        repoRoot,
        ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
        10_000,
      );
      branch = ref.replace(/^origin\//, "");
    } catch (err) {
      const reason = refNotFound(err)
        ? "origin/HEAD is not set; investigators read the local checkout"
        : `could not read origin/HEAD: ${firstLine(err)}`;
      trace(`plan-base-tree: ${reason} — reading the checkout`);
      return local(reason);
    }
    const problem = await branchNameProblem(repoRoot, branch);
    if (problem) {
      trace(`plan-base-tree: ${problem} — reading the checkout`);
      return local(problem);
    }
    const fetched = await fetchBase(repoRoot, branch);
    if (fetched.reason !== undefined) {
      trace(`plan-base-tree: ${fetched.reason} — reading the checkout`);
      return local(fetched.reason);
    }
    sha = fetched.sha ?? "";
  }

  let dir = "";
  try {
    const commonDir = await git(
      repoRoot,
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      10_000,
    );
    const baseRoot = path.join(commonDir, "pi-plan-base");
    await fs.mkdir(baseRoot, { recursive: true });
    // Registrations left by a run whose directory is already gone.
    await git(repoRoot, ["worktree", "prune"], 10_000).catch(() => undefined);
    dir = path.join(baseRoot, randomBytes(8).toString("hex"));
    await sweepStaleBases(repoRoot, baseRoot, dir);
    await git(repoRoot, ["worktree", "add", "--detach", dir, sha], 120_000);
  } catch (err) {
    if (dir) await removeBaseTree(repoRoot, dir);
    const reason = `base tree at ${sha.slice(0, 12)} could not be created (${failureDetail(err)})`;
    trace(`plan-base-tree: ${reason} — reading the checkout`);
    return local(reason);
  }
  return {
    readRoot: dir,
    baseSha: sha,
    release: () => removeBaseTree(repoRoot, dir),
  };
}

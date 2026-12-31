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
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { execp } from "./exec.ts";
import { detectMainline } from "./mainline.ts";
import { planBaseProbeEnabled } from "./plan-base-probe-switch.ts";
import { sanitiseProbeText } from "./probe-cause.ts";
import { trace } from "./trace.ts";
import { runNetGit } from "./work-driver-net-git.ts";

const execFileP = promisify(execFile);
const MAX_OUTPUT_CHARS = 300;

export interface GitProbeResult {
  cwd: string;
  /** The complete argv, including the executable and `-C <cwd>`. */
  argv: string[];
  /** Captured stdout; describeGitProbe bounds it for operator-visible output. */
  stdout: string;
  /** Captured stderr, bounded at capture for diagnostics and error forwarding. */
  stderr: string;
  code: number | string | null | undefined;
  killed?: boolean;
  signal?: string | null;
  timedOut?: boolean;
  message?: string;
}

function errorField(err: unknown, key: string): unknown {
  if (typeof err !== "object" || err === null) return undefined;
  return (err as Record<string, unknown>)[key];
}

function outputField(err: unknown, key: "stdout" | "stderr"): string {
  const value = errorField(err, key);
  return typeof value === "string" ? value : value === undefined ? "" : String(value);
}

/** Run one read-only git probe without turning a refusal into an empty name. */
export async function runGitProbe(
  cwd: string,
  args: string[],
  timeout = 10_000,
): Promise<GitProbeResult> {
  const argv = ["git", "-C", cwd, ...args];
  const common = { cwd, argv: argv.slice(1) };
  try {
    const { stdout, stderr } = await execFileP("git", common.argv, {
      timeout,
      maxBuffer: 64 * 1024,
    });
    return { ...common, argv, stdout, stderr: bounded(stderr), code: 0 };
  } catch (err) {
    const code = errorField(err, "code") as GitProbeResult["code"];
    const killed = errorField(err, "killed") === true;
    const signal = errorField(err, "signal") as string | null | undefined;
    const message = err instanceof Error ? err.message : String(err);
    return {
      ...common,
      argv,
      stdout: outputField(err, "stdout"),
      stderr: bounded(outputField(err, "stderr")),
      code,
      ...(killed ? { killed } : {}),
      ...(signal !== undefined ? { signal } : {}),
      ...(killed && (/timed out/i.test(message) || code === null) ? { timedOut: true } : {}),
      message: bounded(message),
    };
  }
}

function bounded(value: string): string {
  return sanitiseProbeText(value, MAX_OUTPUT_CHARS);
}

function exitLabel(probe: GitProbeResult): string {
  if (typeof probe.code === "number") return String(probe.code);
  if (typeof probe.code === "string") return probe.code;
  if (probe.killed === true) {
    if (probe.timedOut) return "timeout";
    return probe.signal ? `signal ${probe.signal}` : "killed";
  }
  if (probe.code === null) return "null";
  return "unknown";
}

/** The operator-visible evidence for one probe; output is bounded, not debug-gated. */
export function describeGitProbe(probe: GitProbeResult): string {
  const error =
    probe.message && !probe.stderr.trim()
      ? `; error=${JSON.stringify(bounded(probe.message))}`
      : "";
  const cwd = bounded(probe.cwd);
  const argv = probe.argv.map((arg) => bounded(arg));
  return `cwd=${JSON.stringify(cwd)}; git argv=${JSON.stringify(argv)}; exit=${exitLabel(probe)}; stdout=${JSON.stringify(bounded(probe.stdout))}; stderr=${JSON.stringify(bounded(probe.stderr))}${error}`;
}

export function branchNameNotUsable(name: string): string {
  return `default branch name ${JSON.stringify(bounded(name))} is not a usable branch name`;
}

/** Check only the name syntax; every non-zero exit is a failed probe, not a name verdict. */
export async function checkBranchName(repoRoot: string, name: string): Promise<string | undefined> {
  const probe = await runGitProbe(repoRoot, ["check-ref-format", "--branch", name]);
  if (probe.code !== 0 || !probe.stdout.trim()) {
    return `branch-name check failed (${describeGitProbe(probe)})`;
  }
  if (!name || name === "origin" || name.startsWith("-")) {
    return `${branchNameNotUsable(name)} (${describeGitProbe(probe)})`;
  }
  return undefined;
}

function candidateName(output: string): string {
  const ref = output.trim();
  return ref.startsWith("origin/") ? ref.slice(7) : ref;
}

interface CandidateResult {
  branch?: string;
  sha?: string;
  problem?: string;
}

/** Validate a name, then fetch and verify its commit before accepting it. */
async function validateCandidate(
  repoRoot: string,
  output: string,
  source: string,
): Promise<CandidateResult> {
  const branch = candidateName(output);
  const problem = await checkBranchName(repoRoot, branch);
  if (problem) return { problem: `${problem} (${source})` };
  const fetched = await fetchBase(repoRoot, branch);
  if (fetched.sha) return { branch, sha: fetched.sha };
  return { problem: `${fetched.reason ?? "base fetch failed"} (${source})` };
}

export interface PlanBaseBranch {
  branch?: string;
  sha?: string;
  fallback?: string;
}

/** Try symbolic-ref, rev-parse, then the shared mainline resolver, in that order. */
export async function resolvePlanBaseBranch(repoRoot: string): Promise<PlanBaseBranch> {
  const failures: string[] = [];
  const attempts = new Map<string, CandidateResult>();
  const tryCandidate = async (
    output: string,
    source: string,
  ): Promise<CandidateResult | undefined> => {
    const branch = candidateName(output);
    let result = attempts.get(branch);
    if (!result) {
      result = await validateCandidate(repoRoot, output, source);
      attempts.set(branch, result);
    }
    if (result.branch && result.sha) return result;
    failures.push(`${source}: ${result.problem ?? "no usable branch name"}`);
    return undefined;
  };

  const symbolic = await runGitProbe(repoRoot, [
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  const symbolicName = candidateName(symbolic.stdout);
  if (symbolic.code === 0 && symbolicName) {
    const candidate = await tryCandidate(symbolic.stdout, describeGitProbe(symbolic));
    if (candidate) return candidate;
  } else {
    failures.push(
      `symbolic-ref ${symbolic.code === 0 ? "returned an empty name" : "failed"} (${describeGitProbe(symbolic)})`,
    );
  }

  const abbreviated = await runGitProbe(repoRoot, ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
  const abbreviatedName = candidateName(abbreviated.stdout);
  if (abbreviated.code === 0 && abbreviatedName) {
    const candidate = await tryCandidate(abbreviated.stdout, describeGitProbe(abbreviated));
    if (candidate) return candidate;
  } else {
    failures.push(
      `rev-parse --abbrev-ref ${abbreviated.code === 0 ? "returned an empty name" : "failed"} (${describeGitProbe(abbreviated)})`,
    );
  }

  let mainline: Awaited<ReturnType<typeof detectMainline>>;
  try {
    mainline = await detectMainline(repoRoot, execp);
  } catch (err) {
    mainline = { ok: false, reason: bounded(err instanceof Error ? err.message : String(err)) };
  }
  if (mainline.ok) {
    const candidate = await tryCandidate(mainline.branch, "shared mainline resolver");
    if (candidate) return candidate;
  } else {
    failures.push(`detectMainline: ${bounded(mainline.reason)}`);
  }

  return {
    fallback: `could not resolve origin/<default> (cwd=${JSON.stringify(bounded(repoRoot))}): ${failures.join("; ") || "no candidate returned a name"}`,
  };
}

const git = async (cwd: string, args: string[], timeout = 60_000): Promise<string> => {
  if (!planBaseProbeEnabled()) {
    const { stdout } = await execFileP("git", ["-C", cwd, ...args], { timeout });
    return stdout.trim();
  }
  const probe = await runGitProbe(cwd, args, timeout);
  if (probe.code === 0) return probe.stdout.trim();
  throw Object.assign(new Error(probe.message), {
    code: probe.code,
    stdout: probe.stdout,
    stderr: probe.stderr,
    probe,
  });
};

/** git's stderr when the process left some, else the error's message. */
function stderrOf(err: unknown): string {
  if (typeof err === "object" && err !== null && "stderr" in err) {
    if (typeof err.stderr === "string" && err.stderr.trim()) return err.stderr;
  }
  return err instanceof Error ? err.message : String(err);
}

/** The first non-empty line of git's stderr: the reason, not the "Command failed" header. */
function firstLine(err: unknown): string {
  return (
    stderrOf(err)
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "unknown error"
  );
}

/** Keep the structured probe on git() failures; legacy errors use the old first line. */
function failureDetail(err: unknown): string {
  if (typeof err === "object" && err !== null && "probe" in err) {
    const probe = (err as { probe?: GitProbeResult }).probe;
    if (probe) return describeGitProbe(probe);
  }
  return planBaseProbeEnabled() ? bounded(firstLine(err)) : firstLine(err);
}

function branchLabel(branch: string): string {
  return planBaseProbeEnabled() ? bounded(branch) : branch;
}

/** Fetch first, then verify the remote-tracking commit; either can recreate a missing ref. */
async function fetchBase(
  repoRoot: string,
  branch: string,
): Promise<{ sha?: string; reason?: string }> {
  try {
    // Keep this fetch's existing 120 s bound; runNetGit's default is 300 s.
    await runNetGit(execp, "git", {
      cwd: repoRoot,
      argv: ["fetch", "--quiet", "origin", "--end-of-options", branch],
      timeoutMs: 120_000,
    });
  } catch (err) {
    return { reason: `fetch origin ${branchLabel(branch)} failed (${failureDetail(err)})` };
  }
  try {
    const sha = await git(
      repoRoot,
      ["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`],
      10_000,
    );
    return { sha };
  } catch (err) {
    return {
      reason: `origin/${branchLabel(branch)} does not resolve after the fetch (${failureDetail(err)})`,
    };
  }
}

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
  /** Why the run reads the local checkout after name resolution, fetch or base-tree failure. */
  baseFallback?: string;
  /** Remove this run's base tree. Never throws. */
  release(): Promise<void>;
}

/** Why a default-branch name may not reach git, or undefined when it may. */
export async function branchNameProblem(
  repoRoot: string,
  name: string,
): Promise<string | undefined> {
  if (planBaseProbeEnabled()) return checkBranchName(repoRoot, name);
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
  const local = (baseFallback?: string): PlanBase => ({
    readRoot: repoRoot,
    ...(baseFallback ? { baseFallback } : {}),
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
      return local(reason);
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

/** Diagnostic origin/<default> probes for /plan, kept separate from worktree plumbing. */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { execp } from "./exec.ts";
import { detectMainline } from "./mainline.ts";
import { planBaseProbeEnabled } from "./plan-base-probe-switch.ts";
import { sanitiseProbeText } from "./probe-cause.ts";
import { isNetGitTimeout, runNetGit } from "./work-driver-net-git.ts";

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

function bounded(value: string): string {
  return sanitiseProbeText(value, MAX_OUTPUT_CHARS);
}

/** Run one read-only git probe without turning a refusal into an empty name. */
export async function runGitProbe(
  cwd: string,
  args: string[],
  timeout = 10_000,
): Promise<GitProbeResult> {
  const argv = ["git", "-C", cwd, ...args];
  try {
    const { stdout, stderr } = await execFileP("git", argv.slice(1), {
      timeout,
      maxBuffer: 64 * 1024,
    });
    return { cwd, argv, stdout, stderr: bounded(stderr), code: 0 };
  } catch (err) {
    const code = errorField(err, "code") as GitProbeResult["code"];
    const killed = errorField(err, "killed") === true;
    const signal = errorField(err, "signal") as string | null | undefined;
    const message = err instanceof Error ? err.message : String(err);
    return {
      cwd,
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

function exitLabel(probe: GitProbeResult): string {
  if (typeof probe.code === "number") return String(probe.code);
  if (typeof probe.code === "string") return probe.code;
  if (probe.timedOut) return "timeout";
  if (probe.killed === true) {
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
  return `cwd=${JSON.stringify(bounded(probe.cwd))}; git argv=${JSON.stringify(probe.argv.map((arg) => bounded(arg)))}; exit=${exitLabel(probe)}; stdout=${JSON.stringify(bounded(probe.stdout))}; stderr=${JSON.stringify(bounded(probe.stderr))}${error}`;
}

export function branchNameNotUsable(name: string): string {
  return `default branch name ${JSON.stringify(bounded(name))} is not a usable branch name`;
}

/** Check only the name syntax; callers reject an ambiguous bare `origin` answer separately. */
export async function checkBranchName(
  repoRoot: string,
  name: string,
  allowOrigin = true,
): Promise<string | undefined> {
  const probe = await runGitProbe(repoRoot, ["check-ref-format", "--branch", name]);
  if (probe.code !== 0) {
    return `branch-name check failed (${describeGitProbe(probe)})`;
  }
  if (!name || name.startsWith("-") || (name === "origin" && !allowOrigin)) {
    return `${branchNameNotUsable(name)} (${describeGitProbe(probe)})`;
  }
  return undefined;
}

/** Normalise ref-probe output; detectMainline already returns a bare branch. */
export function candidateName(output: string): string {
  const ref = output.trim();
  return ref.startsWith("origin/") ? ref.slice(7) : ref;
}

/** git's stderr when the process left some, else the error's message. */
export function stderrOf(err: unknown): string {
  if (typeof err === "object" && err !== null && "stderr" in err) {
    if (typeof err.stderr === "string" && err.stderr.trim()) return err.stderr;
  }
  return err instanceof Error ? err.message : String(err);
}

/** The first non-empty line of git's stderr: the reason, not the "Command failed" header. */
export function firstLine(err: unknown): string {
  return (
    stderrOf(err)
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "unknown error"
  );
}

/** Keep the structured probe on git() failures; legacy errors use the old first line. */
export function failureDetail(err: unknown): string {
  if (planBaseProbeEnabled() && typeof err === "object" && err !== null && "probe" in err) {
    const probe = (err as { probe?: GitProbeResult }).probe;
    if (probe) return describeGitProbe(probe);
  }
  return planBaseProbeEnabled() ? bounded(firstLine(err)) : firstLine(err);
}

/**
 * Resolve the common dir used by the plan path scrub. A missing `.git` means
 * this is not a worktree and there is no common dir to fold; an existing one
 * whose probes fail is an error, never permission to publish unscrubbed paths.
 */
export async function planGitCommonDir(repoRoot: string): Promise<string | undefined> {
  try {
    const dir = await gitOutput(repoRoot, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    if (dir !== "") return dir;
    throw new Error("git printed no common dir");
  } catch (absoluteError) {
    try {
      const legacy = await gitOutput(repoRoot, ["rev-parse", "--git-common-dir"]);
      if (legacy === "") throw new Error("git printed no common dir");
      return path.isAbsolute(legacy) ? legacy : path.resolve(repoRoot, legacy);
    } catch {
      const optionalStat = async (file: string) => {
        try {
          return await stat(file);
        } catch (err) {
          if ((err as { code?: unknown }).code === "ENOENT") return undefined;
          throw absoluteError;
        }
      };
      const marker = await optionalStat(path.join(repoRoot, ".git"));
      if (marker === undefined) return undefined;
      if (marker.isFile()) throw absoluteError;
      // ensureGitExclude creates .git/info/exclude in scratch filing roots;
      // that artifact alone does not make the directory a repository.
      const head = await optionalStat(path.join(repoRoot, ".git", "HEAD"));
      const config = await optionalStat(path.join(repoRoot, ".git", "config"));
      const exclude = await optionalStat(path.join(repoRoot, ".git", "info", "exclude"));
      if (head === undefined && config === undefined && exclude !== undefined) return undefined;
      throw absoluteError;
    }
  }
}

/** The output-returning git wrapper; off retains the original execFile error shape. */
export async function gitOutput(cwd: string, args: string[], timeout = 10_000): Promise<string> {
  if (!planBaseProbeEnabled()) {
    const { stdout } = await execFileP("git", ["-C", cwd, ...args], { timeout });
    return stdout.trim();
  }
  const probe = await runGitProbe(cwd, args, timeout);
  if (probe.code === 0) return probe.stdout.trim();
  throw Object.assign(new Error(probe.message ?? `git exited ${exitLabel(probe)}`), {
    code: probe.code,
    stdout: probe.stdout,
    stderr: probe.stderr,
    probe,
  });
}

function branchLabel(branch: string): string {
  return planBaseProbeEnabled() ? bounded(branch) : branch;
}

function probeFromError(cwd: string, args: string[], err: unknown): GitProbeResult {
  const code = errorField(err, "code") as GitProbeResult["code"];
  const killed = errorField(err, "killed") === true;
  const signal = errorField(err, "signal") as string | null | undefined;
  const message = err instanceof Error ? err.message : String(err);
  return {
    cwd,
    argv: ["git", "-C", cwd, ...args],
    stdout: outputField(err, "stdout"),
    stderr: bounded(outputField(err, "stderr")),
    code,
    ...(killed ? { killed } : {}),
    ...(signal !== undefined ? { signal } : {}),
    timedOut: isNetGitTimeout(err) || (killed && (/timed out/i.test(message) || code === null)),
    message: bounded(message),
  };
}

/** Fetch first, then verify the remote-tracking commit; either can recreate a missing ref. */
export async function fetchBase(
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
    const args = ["fetch", "--quiet", "origin", "--end-of-options", branch];
    const detail = planBaseProbeEnabled()
      ? describeGitProbe(probeFromError(repoRoot, args, err))
      : failureDetail(err);
    return { reason: `fetch origin ${branchLabel(branch)} failed (${detail})` };
  }
  const ref = ["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`];
  if (planBaseProbeEnabled()) {
    const probe = await runGitProbe(repoRoot, ref);
    if (probe.code === 0 && probe.stdout.trim()) return { sha: probe.stdout.trim() };
    return {
      reason: `origin/${branchLabel(branch)} does not resolve after the fetch (${describeGitProbe(probe)})`,
    };
  }
  try {
    const sha = await gitOutput(repoRoot, ref);
    return { sha };
  } catch (err) {
    return {
      reason: `origin/${branchLabel(branch)} does not resolve after the fetch (${failureDetail(err)})`,
    };
  }
}

interface CandidateResult {
  branch?: string;
  sha?: string;
  problem?: string;
}

/** Validate a name, then fetch and verify its commit before accepting it. */
async function validateCandidate(
  repoRoot: string,
  branch: string,
  source: string,
  allowOrigin: boolean,
): Promise<CandidateResult> {
  const problem = await checkBranchName(repoRoot, branch, allowOrigin);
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
    branch: string,
    source: string,
    allowOrigin: boolean,
  ): Promise<CandidateResult | undefined> => {
    const key = `${allowOrigin ? "named" : "ambiguous"}:${branch}`;
    let result = attempts.get(key);
    if (!result) {
      result = await validateCandidate(repoRoot, branch, source, allowOrigin);
      attempts.set(key, result);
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
    const candidate = await tryCandidate(
      symbolicName,
      describeGitProbe(symbolic),
      symbolic.stdout.trim().startsWith("origin/"),
    );
    if (candidate) return candidate;
  } else {
    failures.push(
      `symbolic-ref ${symbolic.code === 0 ? "returned an empty name" : "failed"} (${describeGitProbe(symbolic)})`,
    );
  }

  const abbreviated = await runGitProbe(repoRoot, ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
  const abbreviatedName = candidateName(abbreviated.stdout);
  if (abbreviated.code === 0 && abbreviatedName) {
    const candidate = await tryCandidate(
      abbreviatedName,
      describeGitProbe(abbreviated),
      abbreviated.stdout.trim().startsWith("origin/"),
    );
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
    // Unlike the ref probes, detectMainline has already removed any remote prefix.
    const candidate = await tryCandidate(
      mainline.branch,
      "detectMainline (shared mainline resolver)",
      true,
    );
    if (candidate) return candidate;
  } else {
    failures.push(`detectMainline: ${bounded(mainline.reason)}`);
  }

  return {
    fallback: `could not resolve origin/<default> (cwd=${JSON.stringify(bounded(repoRoot))}): ${failures.join("; ") || "no candidate returned a name"}`,
  };
}

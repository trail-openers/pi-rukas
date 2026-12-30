/**
 * plan-base-probe — diagnostic origin/<default> name resolution for /plan.
 *
 * The first probe is deliberately not allowed to turn a failed or empty git
 * answer into a branch name. Every probe retains its argv, status and output;
 * the fallback chain only accepts a name after git has validated both the name
 * and the remote ref. The legacy reader in plan-base-tree.ts remains the
 * `PI_ENSEMBLE_PLAN_BASE_PROBE=0` path.
 */
import { execp } from "./exec.ts";
import { detectMainline } from "./mainline.ts";

const OUTPUT_LIMIT = 300;

/** The new probe path is on unless the operator explicitly restores the old one. */
export function planBaseProbeEnabled(): boolean {
  return process.env.PI_ENSEMBLE_PLAN_BASE_PROBE !== "0";
}

export interface GitProbe {
  cwd: string;
  args: string[];
  argv: string[];
  stdout: string;
  stderr: string;
  code: unknown;
  killed?: boolean;
  signal?: unknown;
  error?: unknown;
}

export type GitExecutor = (cwd: string, args: string[], timeout?: number) => Promise<GitProbe>;

export interface PlanBranchResolution {
  branch?: string;
  /** The fallback disclosed to an ordinary run. */
  reason: string;
  /** The diagnostic reason used by a confirm that cannot key its cache. */
  detail: string;
}

function firstLine(err: unknown): string {
  const message =
    typeof err === "object" &&
    err !== null &&
    "stderr" in err &&
    typeof err.stderr === "string" &&
    err.stderr.trim()
      ? err.stderr
      : err instanceof Error
        ? err.message
        : String(err);
  const line =
    message
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "unknown error";
  return boundGitOutput(line);
}

/** Keep one bounded, operator-readable line from each raw output stream. */
export function boundGitOutput(raw: string): string {
  const line = raw.replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  return chars.length <= OUTPUT_LIMIT ? line : `${chars.slice(0, OUTPUT_LIMIT - 3).join("")}...`;
}

function exitDescription(probe: GitProbe): string {
  if (typeof probe.code === "number") return `exit code ${probe.code}`;
  const message = probe.error instanceof Error ? probe.error.message : String(probe.error ?? "");
  if (probe.killed || (probe.code === null && /timed out/i.test(message))) {
    if (/timed out/i.test(message)) return "timed out";
    return typeof probe.signal === "string" && probe.signal
      ? `killed by ${probe.signal}`
      : "killed";
  }
  if (typeof probe.code === "string" && probe.code) return `error ${probe.code}`;
  return "exit code unknown";
}

/** The complete evidence for one probe, including a successful empty answer. */
function probeDetail(probe: GitProbe): string {
  const command = `git -C ${probe.cwd} ${probe.args.join(" ")}`;
  const errorOutput = probe.error && !probe.stderr ? firstLine(probe.error) : "";
  const errorDetail = errorOutput ? `; error=${JSON.stringify(boundGitOutput(errorOutput))}` : "";
  return `cwd=${JSON.stringify(probe.cwd)}; command=${JSON.stringify(command)}; argv=${JSON.stringify(probe.argv)}; ${exitDescription(probe)}; stdout=${JSON.stringify(boundGitOutput(probe.stdout))}; stderr=${JSON.stringify(boundGitOutput(probe.stderr))}${errorDetail}`;
}

export { probeDetail as gitProbeDetail };

function probeFailed(probe: GitProbe): boolean {
  return (
    probe.error !== undefined ||
    probe.killed === true ||
    (typeof probe.code === "number" ? probe.code !== 0 : true)
  );
}

function refNotFound(probe: GitProbe): boolean {
  const message = probe.error instanceof Error ? probe.error.message : "";
  return probe.code === 128 && /is not a symbolic ref/.test(`${probe.stderr}\n${message}`);
}

function repoError(probe: GitProbe): boolean {
  const message = probe.error instanceof Error ? probe.error.message : "";
  return /not a git repository|cannot change to|No such file or directory/i.test(
    `${probe.stderr}\n${message}`,
  );
}

function branchTail(raw: string): string {
  return raw.startsWith("origin/") ? raw.slice(7) : raw;
}

interface CandidateResult {
  branch?: string;
  problem?: string;
}

/** Turn a rejecting executor into the same evidence shape as a non-zero exit. */
async function runProbe(exec: GitExecutor, cwd: string, args: string[]): Promise<GitProbe> {
  try {
    return await exec(cwd, args, 10_000);
  } catch (err) {
    const e = err as {
      stdout?: unknown;
      stderr?: unknown;
      code?: unknown;
      killed?: unknown;
      signal?: unknown;
    };
    return {
      cwd,
      args,
      argv: ["-C", cwd, ...args],
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: boundGitOutput(typeof e.stderr === "string" ? e.stderr : ""),
      code: e.code,
      killed: e.killed === true,
      signal: e.signal,
      error: err,
    };
  }
}

/** A name is usable only after both git checks, not merely after a zero exit. */
async function probeCandidate(
  repoRoot: string,
  raw: string,
  exec: GitExecutor,
): Promise<CandidateResult> {
  const name = branchTail(raw.trim());
  const invalid = !name || name.startsWith("-") || name === "origin";
  const check = await runProbe(exec, repoRoot, ["check-ref-format", "--branch", name]);
  if (invalid) {
    return {
      problem: `default branch name ${JSON.stringify(name)} is not a usable branch name (${probeDetail(check)})`,
    };
  }
  if (probeFailed(check)) return { problem: `branch-name check failed (${probeDetail(check)})` };
  const ref = await runProbe(exec, repoRoot, [
    "rev-parse",
    "--verify",
    `refs/remotes/origin/${name}^{commit}`,
  ]);
  if (probeFailed(ref) || !ref.stdout.trim()) {
    return {
      problem: `origin/${name} does not resolve to a commit (${probeDetail(ref)})`,
    };
  }
  return { branch: name };
}

/**
 * Resolve in the required order. A failed or empty answer is evidence, never a
 * branch: try rev-parse, then the shared mainline detector, and validate each
 * candidate before returning it.
 */
export async function probePlanBranch(
  repoRoot: string,
  exec: GitExecutor,
): Promise<PlanBranchResolution> {
  const failures: string[] = [];
  let sawCandidate = false;
  let symbolicMissing = false;
  let symbolicFailed = false;
  let symbolicBlank = false;
  let symbolicProblem: string | undefined;
  let unreadableRepo = false;
  let firstError: GitProbe | undefined;

  const symbolic = await runProbe(exec, repoRoot, [
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (probeFailed(symbolic)) {
    firstError ??= symbolic;
    symbolicFailed = true;
    symbolicMissing = refNotFound(symbolic);
    unreadableRepo ||= repoError(symbolic);
    failures.push(probeDetail(symbolic));
  } else {
    const raw = symbolic.stdout.trim();
    if (!raw) {
      sawCandidate = true;
      symbolicBlank = true;
      failures.push(
        `symbolic-ref returned an empty name (default branch name "" is not a usable branch name; ${probeDetail(symbolic)})`,
      );
    } else {
      sawCandidate = true;
      const candidate = await probeCandidate(repoRoot, raw, exec);
      if (candidate.branch) return { branch: candidate.branch, reason: "", detail: "" };
      symbolicProblem = candidate.problem;
      failures.push(
        `symbolic-ref candidate ${JSON.stringify(raw)}: ${candidate.problem} (${probeDetail(symbolic)})`,
      );
    }
  }

  const revParse = await runProbe(exec, repoRoot, ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
  if (probeFailed(revParse)) {
    firstError ??= revParse;
    unreadableRepo ||= repoError(revParse);
    failures.push(probeDetail(revParse));
  } else {
    const raw = revParse.stdout.trim();
    if (!raw) {
      sawCandidate = true;
      failures.push(
        `rev-parse returned an empty name (default branch name "" is not a usable branch name; ${probeDetail(revParse)})`,
      );
    } else {
      sawCandidate = true;
      const candidate = await probeCandidate(repoRoot, raw, exec);
      if (candidate.branch) return { branch: candidate.branch, reason: "", detail: "" };
      failures.push(
        `rev-parse candidate ${JSON.stringify(raw)}: ${candidate.problem} (${probeDetail(revParse)})`,
      );
    }
  }

  let mainline: Awaited<ReturnType<typeof detectMainline>> | undefined;
  try {
    mainline = await detectMainline(repoRoot, (command, opts) =>
      execp(command, { ...opts, cwd: repoRoot }),
    );
  } catch (err) {
    failures.push(`detectMainline threw: ${firstLine(err)}`);
  }
  if (mainline?.ok) {
    sawCandidate = true;
    const candidate = await probeCandidate(repoRoot, mainline.branch, exec);
    if (candidate.branch) return { branch: candidate.branch, reason: "", detail: "" };
    failures.push(
      `detectMainline candidate ${JSON.stringify(mainline.branch)}: ${candidate.problem}`,
    );
  } else if (mainline) {
    failures.push(`detectMainline: ${mainline.reason}`);
  }

  const detail = failures.length
    ? `origin/<default>: ${failures.join("; ")}`
    : "origin/<default> could not be resolved";
  const missingOnly = symbolicMissing && !sawCandidate;
  let reason = detail;
  if (unreadableRepo && firstError) {
    reason = `could not read origin/HEAD: ${firstLine(firstError.error ?? firstError.stderr)}; ${detail}`;
  } else if (missingOnly) {
    reason = "origin/HEAD is not set; investigators read the local checkout";
  } else if (symbolicFailed) {
    reason = `could not read origin/HEAD: ${detail}`;
  } else if (symbolicBlank) {
    reason = `default branch name "" is not a usable branch name; ${detail}`;
  } else if (symbolicProblem) {
    reason = `${symbolicProblem}; ${detail}`;
  }
  return { reason, detail };
}

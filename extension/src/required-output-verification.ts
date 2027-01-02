/** Harness-derived changed-file and line-count evidence for required outputs. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import { REQUIRED_OUTPUT_SUMMARY } from "./report-completeness.ts";
import { readRequiredOutputSectionContent } from "./required-output-sections.ts";
import type {
  RequiredOutputBaseline,
  RequiredOutputCheck,
  RequiredOutputItem,
  RequiredOutputVerification,
} from "./required-output-types.ts";
import type { DispatchSpec } from "./types.ts";

export function verificationOf(item: RequiredOutputItem): RequiredOutputVerification | undefined {
  if (typeof item === "string") return undefined;
  if (item.verify !== undefined) return item.verify;
  if (item.paths !== undefined || (item.expected !== undefined && Array.isArray(item.expected)))
    return "changed-files";
  if (item.path !== undefined || item.maxLines !== undefined || typeof item.expected === "number")
    return "line-count";
  return undefined;
}

export function harnessVerified(item: RequiredOutputItem): boolean {
  return verificationOf(item) !== undefined;
}

/** Capture HEAD before a child can commit, for harness-derived changed files. */
export function captureRequiredOutputBase(
  spec: Pick<DispatchSpec, "cwd" | "requiredOutputs">,
): string | null | undefined {
  if (!spec.requiredOutputs?.some((item) => verificationOf(item) === "changed-files"))
    return undefined;
  try {
    const head = git(["rev-parse", "HEAD"], spec.cwd ?? process.cwd()).trim();
    return head === "" ? null : head;
  } catch {
    return null;
  }
}

function outputPaths(stdout: string): string[] {
  const records = stdout.includes("\0") ? stdout.split("\0") : stdout.split(/\r\n|\n|\r/);
  // Git's -z format is the authority here. In particular, do not trim a legal
  // filename: leading/trailing spaces are path bytes, not record formatting.
  return records.filter((record) => record !== "");
}

function git(args: string[], cwd: string): string {
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
  });
}

/** Git path records and fingerprints use repository-root-relative names from every cwd. */
function repositoryRoot(cwd: string): string {
  return git(["rev-parse", "--show-toplevel"], cwd).trim();
}

/** Fingerprint a path without following a symlink or escaping the dispatch tree. */
function fingerprint(cwd: string, rel: string): string {
  const root = realpathSync(cwd);
  const file = path.resolve(cwd, rel);
  const parent = realpathSync(path.dirname(file));
  if (parent !== root && !parent.startsWith(`${root}${path.sep}`))
    throw new Error(`path escapes the dispatch tree: ${rel}`);
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) return `link:${readlinkSync(file)}`;
  if (!stat.isFile()) return `other:${stat.mode}`;
  const real = realpathSync(file);
  if (real !== root && !real.startsWith(`${root}${path.sep}`))
    throw new Error(`path resolves outside the dispatch tree: ${rel}`);
  const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
  return `file:${stat.mode & 0o777}:${hash}`;
}

function fingerprintOrAbsent(cwd: string, rel: string): string {
  try {
    return fingerprint(cwd, rel);
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return "absent";
    throw err;
  }
}

/** Capture the pre-child state of paths that a dirty worktree already reports. */
export function captureRequiredOutputBaseline(
  spec: Pick<DispatchSpec, "cwd" | "requiredOutputs">,
): RequiredOutputBaseline | null | undefined {
  if (!spec.requiredOutputs?.some((item) => verificationOf(item) === "changed-files"))
    return undefined;
  const head = captureRequiredOutputBase(spec);
  if (head === null || head === undefined) return null;
  try {
    const cwd = repositoryRoot(spec.cwd ?? process.cwd());
    const tracked = git(["diff", "--no-renames", "--name-only", "-z", "HEAD"], cwd);
    const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], cwd);
    const files: Record<string, string> = {};
    for (const rel of new Set([...outputPaths(tracked), ...outputPaths(untracked)]))
      files[rel] = fingerprint(cwd, rel);
    return { head, files };
  } catch {
    return null;
  }
}

/** Resolve and capture the internal base fields without adding keys for undeclared items. */
export function requiredOutputState(
  spec: Pick<
    DispatchSpec,
    "cwd" | "requiredOutputs" | "requiredOutputBase" | "requiredOutputBaseline"
  >,
): Pick<DispatchSpec, "requiredOutputBase" | "requiredOutputBaseline"> {
  const baseline =
    spec.requiredOutputBaseline === undefined
      ? captureRequiredOutputBaseline(spec)
      : spec.requiredOutputBaseline;
  const base =
    spec.requiredOutputBase === undefined
      ? baseline === undefined
        ? captureRequiredOutputBase(spec)
        : (baseline?.head ?? null)
      : spec.requiredOutputBase;
  return {
    ...(base === undefined ? {} : { requiredOutputBase: base }),
    ...(baseline === undefined ? {} : { requiredOutputBaseline: baseline }),
  };
}

function changedFiles(
  cwd: string,
  base: string | null | undefined,
  baseline?: RequiredOutputBaseline | null,
): string[] {
  if (
    (base === undefined && baseline === undefined) ||
    base === null ||
    baseline === null ||
    baseline?.head === null
  )
    throw new Error("the dispatch base could not be captured");
  if (baseline !== undefined && base !== undefined && base !== baseline.head)
    throw new Error("the dispatch base and its captured baseline disagree");
  const at = baseline?.head ?? base ?? "HEAD";
  const root = repositoryRoot(cwd);
  const tracked = git(["diff", "--no-renames", "--name-only", "-z", at], root);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], root);
  const current = new Set([...outputPaths(tracked), ...outputPaths(untracked)]);
  if (baseline === undefined) return [...current];
  const candidates = new Set([...current, ...Object.keys(baseline.files)]);
  return [...candidates].filter((rel) => {
    const before = baseline.files[rel];
    return before === undefined || before !== fingerprintOrAbsent(root, rel);
  });
}

function claimedChangedFiles(report: string, item: RequiredOutputItem): string[] | undefined {
  const content = readRequiredOutputSectionContent(report, item);
  if (content === undefined) return undefined;
  return content
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && line !== REQUIRED_OUTPUT_SUMMARY);
}

function sameStrings(actual: readonly string[], expected: readonly string[]): boolean {
  const a = new Set(actual);
  const e = new Set(expected);
  return a.size === e.size && [...a].every((value) => e.has(value));
}

function lineCount(text: string): number {
  if (text === "") return 0;
  const lines = text.split(/\r\n|\n|\r/).length;
  return lines - (/(?:\r\n|\n|\r)$/.test(text) ? 1 : 0);
}

const MAX_LINE_COUNT_BYTES = 1024 * 1024;

function fileLineCount(item: Exclude<RequiredOutputItem, string>, cwd: string): number {
  if (item.path === undefined) throw new Error(`line-count output ${item.name} has no path`);
  const root = path.resolve(cwd);
  const file = path.resolve(root, item.path);
  if (file !== root && !file.startsWith(`${root}${path.sep}`))
    throw new Error(`line-count path escapes the dispatch cwd: ${item.path}`);
  const rootReal = realpathSync(root);
  const fileReal = realpathSync(file);
  if (fileReal !== rootReal && !fileReal.startsWith(`${rootReal}${path.sep}`))
    throw new Error(`line-count path resolves outside the dispatch cwd: ${item.path}`);
  const initial = lstatSync(file);
  if (!initial.isFile() || initial.isSymbolicLink())
    throw new Error(`line-count path is not a regular file: ${item.path}`);
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_LINE_COUNT_BYTES)
      throw new Error(`line-count file is not a bounded regular file: ${item.path}`);
    return lineCount(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

export interface RequiredOutputVerifyOptions {
  /** Original HEAD captured before the child could commit. */
  base?: string | null;
  /** Pre-child fingerprints for a dirty dispatch tree. */
  baseline?: RequiredOutputBaseline | null;
  /** Final report, used to check a changed-files claim when the caller supplied one. */
  report?: string;
}

/** Verify harness-derived values and any changed-files claim against them. */
export function verifyRequiredOutputs(
  declaration: readonly RequiredOutputItem[],
  cwd: string,
  options: RequiredOutputVerifyOptions = {},
): NonNullable<RequiredOutputCheck["verification"]> {
  const out: NonNullable<RequiredOutputCheck["verification"]> = [];
  // Every changed-files item in one declaration reads the same git state.
  // Cache that read per verification pass, including its failure, rather than
  // launching two synchronous git processes per declared item.
  let changedValue: string[] | undefined;
  let changedError: unknown;
  let changedFailed = false;
  const changedFor = (): string[] => {
    if (!changedFailed && changedValue === undefined) {
      try {
        changedValue = changedFiles(cwd, options.base, options.baseline);
      } catch (err) {
        changedFailed = true;
        changedError = err;
      }
    }
    if (changedFailed) throw changedError;
    return changedValue ?? [];
  };
  for (const raw of declaration) {
    if (typeof raw === "string") continue;
    const kind = verificationOf(raw);
    if (kind === undefined) continue;
    const name = raw.name;
    try {
      if (kind === "changed-files") {
        const actual = changedFor();
        const expected =
          raw.expected !== undefined && Array.isArray(raw.expected) ? raw.expected : raw.paths;
        const claimed =
          options.report === undefined ? undefined : claimedChangedFiles(options.report, raw);
        const expectedMatches = expected === undefined || sameStrings(actual, expected);
        const claimMatches = claimed === undefined || sameStrings(actual, claimed);
        const ok = expectedMatches && claimMatches;
        const mismatch =
          expected !== undefined && !expectedMatches
            ? `expected ${expected.join(", ") || "no paths"}`
            : claimed !== undefined && !claimMatches
              ? `child claim ${claimed.join(", ") || "no paths"}`
              : "";
        out.push({
          name,
          kind,
          status: ok ? "verified" : "failed",
          verification: ok ? "verified" : "not-verified",
          value: actual,
          detail: ok
            ? `harness git diff: ${actual.join(", ") || "no paths"}`
            : `harness git diff contains ${actual.join(", ") || "no paths"}; ${mismatch}`,
        });
      } else {
        const count = fileLineCount(raw, cwd);
        const exact = typeof raw.expected === "number" ? raw.expected : undefined;
        const ok =
          (exact === undefined || count === exact) &&
          (raw.maxLines === undefined || count <= raw.maxLines);
        out.push({
          name,
          kind,
          status: ok ? "verified" : "failed",
          verification: ok ? "verified" : "not-verified",
          value: count,
          detail: `harness read ${raw.path}: ${count} line(s)${exact === undefined ? (raw.maxLines === undefined ? "" : ` (maximum ${raw.maxLines})`) : ` (expected ${exact})`}`,
        });
      }
    } catch (err) {
      out.push({
        name,
        kind,
        status: "failed",
        verification: "not-verified",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}

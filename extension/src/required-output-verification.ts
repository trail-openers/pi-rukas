/** Harness-derived changed-file and line-count evidence for required outputs. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isFullCommitSha } from "./commit-sha.ts";
import { scrubGitLocation } from "./git-env.ts";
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

function git(args: string[], cwd: string): string {
  const env = { ...process.env };
  scrubGitLocation(env);
  return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function outputPaths(stdout: string): string[] {
  const records = stdout.includes("\0") ? stdout.split("\0") : stdout.split(/\r\n|\n|\r/);
  return records.filter((record) => record !== "");
}

function repositoryRoot(cwd: string): string {
  return git(["rev-parse", "--show-toplevel"], cwd).trim();
}

/** The repository identity used to reject ambiguous parallel verification. */
export function requiredOutputRepositoryRoot(cwd?: string): string {
  const where = cwd ?? process.cwd();
  try {
    return repositoryRoot(where);
  } catch {
    return path.resolve(where);
  }
}

function pinnedGit(args: string[], root: string, gitDir: string, index?: string): string {
  const env = { ...process.env };
  scrubGitLocation(env);
  if (index !== undefined) env.GIT_INDEX_FILE = index;
  return execFileSync(
    "git",
    [`--git-dir=${gitDir}`, `--work-tree=${root}`, "-c", "core.fsmonitor=false", ...args],
    {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
}

function assertBaseSha(value: string | null | undefined, field: string): void {
  if (value !== undefined && value !== null && !isFullCommitSha(value))
    throw new Error(`${field} must be a full commit sha or null`);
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

/** Capture the pre-child state of paths already dirty or untracked. */
export function captureRequiredOutputBaseline(
  spec: Pick<DispatchSpec, "cwd" | "requiredOutputs" | "requiredOutputBase">,
): RequiredOutputBaseline | null | undefined {
  if (!spec.requiredOutputs?.some((item) => verificationOf(item) === "changed-files"))
    return undefined;
  const head =
    spec.requiredOutputBase === undefined
      ? captureRequiredOutputBase(spec)
      : spec.requiredOutputBase;
  if (head === null || head === undefined) return null;
  try {
    const root = repositoryRoot(spec.cwd ?? process.cwd());
    const gitDir = git(["rev-parse", "--absolute-git-dir"], root).trim();
    const gitStat = statSync(gitDir);
    const tracked = git(["diff", "--no-renames", "--name-only", "-z", head], root);
    const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], root);
    const files = Object.create(null) as Record<string, string>;
    for (const rel of new Set([...outputPaths(tracked), ...outputPaths(untracked)]))
      files[rel] = fingerprintOrAbsent(root, rel);
    return {
      head,
      files,
      root,
      gitDir,
      gitDirIdentity: `${gitStat.dev}:${gitStat.ino}`,
    };
  } catch {
    return null;
  }
}

export function requiredOutputState(
  spec: Pick<
    DispatchSpec,
    "cwd" | "requiredOutputs" | "requiredOutputBase" | "requiredOutputBaseline"
  >,
): Pick<DispatchSpec, "requiredOutputBase" | "requiredOutputBaseline"> {
  assertBaseSha(spec.requiredOutputBase, "requiredOutputBase");
  assertBaseSha(spec.requiredOutputBaseline?.head, "requiredOutputBaseline.head");
  if (spec.requiredOutputBase === null && spec.requiredOutputBaseline === undefined)
    return { requiredOutputBase: null, requiredOutputBaseline: null };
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
  assertBaseSha(base, "requiredOutputBase");
  assertBaseSha(baseline?.head, "requiredOutputBaseline.head");
  if (base === null || baseline === null || baseline?.head === null)
    throw new Error("the dispatch base could not be captured");
  if (baseline === undefined)
    throw new Error("changed-file verification requires the pre-child baseline");
  if (
    baseline.root === undefined ||
    baseline.gitDir === undefined ||
    baseline.gitDirIdentity === undefined
  )
    throw new Error("the pre-child repository identity could not be captured");
  if (base !== undefined && base !== baseline.head)
    throw new Error("the dispatch base and its captured baseline disagree");
  const at = baseline.head ?? base;
  if (at === undefined) throw new Error("the dispatch base could not be captured");
  const root = baseline.root;
  const gitDir = baseline.gitDir;
  const currentRoot = repositoryRoot(cwd);
  if (realpathSync(currentRoot) !== realpathSync(root))
    throw new Error("the dispatch repository moved during the child");
  const gitStat = statSync(gitDir);
  if (`${gitStat.dev}:${gitStat.ino}` !== baseline.gitDirIdentity)
    throw new Error("the dispatch git metadata was replaced during the child");
  const temporary = mkdtempSync(path.join(tmpdir(), "required-output-index-"));
  const index = path.join(temporary, "index");
  let tracked: string;
  let untracked: string;
  try {
    // Never read the child's index: a fresh base index makes commits, dirty
    // files and skip-worktree masks visible to the same harness-owned diff.
    pinnedGit(["read-tree", at], root, gitDir, index);
    tracked = pinnedGit(["diff", "--no-renames", "--name-only", "-z", at], root, gitDir, index);
    untracked = pinnedGit(
      ["ls-files", "--others", "--exclude-standard", "-z"],
      root,
      gitDir,
      index,
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  const current = new Set([...outputPaths(tracked), ...outputPaths(untracked)]);
  const candidates = new Set([...current, ...Object.keys(baseline.files)]);
  return [...candidates].filter((rel) => {
    const before = baseline.files[rel];
    return before === undefined || before !== fingerprintOrAbsent(root, rel);
  });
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
  let root: string;
  try {
    root = repositoryRoot(cwd);
  } catch (err) {
    // Standalone directories are supported, but a git error inside a worktree
    // must not silently redirect the read to a same-named file in a subdirectory.
    let ancestor = path.resolve(cwd);
    let gitMetadata = false;
    while (true) {
      try {
        lstatSync(path.join(ancestor, ".git"));
        gitMetadata = true;
        break;
      } catch (metadataErr) {
        if ((metadataErr as { code?: unknown }).code !== "ENOENT") {
          gitMetadata = true;
          break;
        }
      }
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
    if (gitMetadata) throw err;
    root = path.resolve(cwd);
  }
  const file = path.resolve(root, item.path);
  if (file !== root && !file.startsWith(`${root}${path.sep}`))
    throw new Error(`line-count path escapes the repository: ${item.path}`);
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
  base?: string | null;
  baseline?: RequiredOutputBaseline | null;
  /** Child prose is deliberately not an input to verification. */
  report?: string;
}

/** Verify only values the harness derives itself; child prose is never compared. */
export function verifyRequiredOutputs(
  declaration: readonly RequiredOutputItem[],
  cwd: string,
  options: RequiredOutputVerifyOptions = {},
): NonNullable<RequiredOutputCheck["verification"]> {
  const out: NonNullable<RequiredOutputCheck["verification"]> = [];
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
    try {
      if (kind === "changed-files") {
        const actual = changedFor();
        const expected =
          raw.expected !== undefined && Array.isArray(raw.expected) ? raw.expected : raw.paths;
        if (expected === undefined)
          throw new Error(`changed-files output ${raw.name} has no expected paths`);
        const ok = sameStrings(actual, expected);
        out.push({
          name: raw.name,
          kind,
          status: ok ? "verified" : "failed",
          verification: ok ? "verified" : "not-verified",
          value: actual,
          detail: ok
            ? `harness git diff: ${actual.join(", ") || "no paths"}`
            : `harness git diff contains ${actual.join(", ") || "no paths"}; expected ${expected?.join(", ") || "no paths"}`,
        });
      } else {
        const exact = typeof raw.expected === "number" ? raw.expected : undefined;
        if ((exact === undefined) === (raw.maxLines === undefined))
          throw new Error(`line-count output ${raw.name} needs exactly one expectation`);
        const count = fileLineCount(raw, cwd);
        const ok =
          (exact === undefined || count === exact) &&
          (raw.maxLines === undefined || count <= raw.maxLines);
        out.push({
          name: raw.name,
          kind,
          status: ok ? "verified" : "failed",
          verification: ok ? "verified" : "not-verified",
          value: count,
          detail: `harness read ${raw.path}: ${count} line(s)${exact === undefined ? (raw.maxLines === undefined ? "" : ` (maximum ${raw.maxLines})`) : ` (expected ${exact})`}`,
        });
      }
    } catch (err) {
      out.push({
        name: raw.name,
        kind,
        status: "failed",
        verification: "not-verified",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}

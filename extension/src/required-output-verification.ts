/** Harness-derived changed-file and line-count evidence for required outputs. */
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type {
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
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: spec.cwd ?? process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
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
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
  });
}

function changedFiles(cwd: string, base: string | null | undefined): string[] {
  if (base === null) throw new Error("the dispatch base could not be captured");
  const at = base ?? "HEAD";
  const tracked = git(["diff", "--no-renames", "--name-only", "-z", at], cwd);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], cwd);
  return [...new Set([...outputPaths(tracked), ...outputPaths(untracked)])];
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
}

/** Verify only values the harness derives itself, never a child-supplied claim. */
export function verifyRequiredOutputs(
  declaration: readonly RequiredOutputItem[],
  cwd: string,
  options: RequiredOutputVerifyOptions = {},
): NonNullable<RequiredOutputCheck["verification"]> {
  const out: NonNullable<RequiredOutputCheck["verification"]> = [];
  for (const raw of declaration) {
    if (typeof raw === "string") continue;
    const kind = verificationOf(raw);
    if (kind === undefined) continue;
    const name = raw.name;
    try {
      if (kind === "changed-files") {
        const actual = changedFiles(cwd, options.base);
        const expected =
          raw.expected !== undefined && Array.isArray(raw.expected) ? raw.expected : raw.paths;
        const ok = expected === undefined || sameStrings(actual, expected);
        out.push({
          name,
          kind,
          status: ok ? "verified" : "failed",
          verification: ok ? "verified" : "not-verified",
          value: actual,
          detail: ok
            ? `harness git diff: ${actual.join(", ") || "no paths"}`
            : `harness git diff contains ${actual.join(", ") || "no paths"}; expected ${expected?.join(", ") || "no paths"}`,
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
        detail: (err as Error).message,
      });
    }
  }
  return out;
}

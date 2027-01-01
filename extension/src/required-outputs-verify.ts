/** Harness-derived verification for the small set of required outputs it can measure itself. */
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { execp } from "./exec.ts";
import {
  type RequiredOutputDeclaration,
  type RequiredOutputItem,
  type RequiredOutputReport,
  normaliseRequiredOutputs,
} from "./required-outputs.ts";

export interface RequiredOutputVerifyDeps {
  run?: (command: string, cwd: string, argv: string[]) => Promise<{ stdout: string }>;
  /** The dispatch's original HEAD; null means it could not be captured. */
  base?: string | null;
}

/** Capture the base before a child can commit, for changed-file verification. */
export async function captureRequiredOutputBase(spec: {
  cwd?: string;
  requiredOutputs?: readonly RequiredOutputDeclaration[];
}): Promise<string | null | undefined> {
  const declaresChangedFiles = spec.requiredOutputs?.some(
    (item) => typeof item !== "string" && item.verify === "changed-files",
  );
  if (!declaresChangedFiles) return undefined;
  try {
    const { stdout } = await execp("git", {
      argv: ["rev-parse", "HEAD"],
      cwd: spec.cwd ?? process.cwd(),
      timeout: 30_000,
    });
    return stdout.trim() === "" ? null : stdout.trim();
  } catch {
    return null;
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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

function outputPaths(stdout: string): string[] {
  const records = stdout.includes("\0") ? stdout.split("\0") : stdout.split(/\r\n|\n|\r/);
  return records.map((record) => record.trim()).filter((record) => record !== "");
}

async function changedFiles(cwd: string, deps: RequiredOutputVerifyDeps): Promise<string[]> {
  if (deps.base === null) throw new Error("the dispatch base could not be captured");
  const run =
    deps.run ??
    (async (command: string, at: string, argv: string[]) =>
      execp(command, { argv, cwd: at, timeout: 30_000 }));
  const base = deps.base ?? "HEAD";
  const [tracked, untracked] = await Promise.all([
    run("git", cwd, ["diff", "--no-renames", "--name-only", "-z", base]),
    run("git", cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return [...new Set([...outputPaths(tracked.stdout), ...outputPaths(untracked.stdout)])];
}

const MAX_LINE_COUNT_BYTES = 1024 * 1024;

async function fileLineCount(item: RequiredOutputItem, cwd: string): Promise<number> {
  if (item.path === undefined) throw new Error(`line-count output ${item.name} has no path`);
  const root = path.resolve(cwd);
  const file = path.resolve(root, item.path);
  if (file !== root && !file.startsWith(`${root}${path.sep}`))
    throw new Error(`line-count path escapes the dispatch cwd: ${item.path}`);
  const [rootReal, fileReal, initial] = await Promise.all([
    realpath(root),
    realpath(file),
    lstat(file),
  ]);
  if (fileReal !== rootReal && !fileReal.startsWith(`${rootReal}${path.sep}`))
    throw new Error(`line-count path resolves outside the dispatch cwd: ${item.path}`);
  if (!initial.isFile() || initial.isSymbolicLink())
    throw new Error(`line-count path is not a regular file: ${item.path}`);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("not a regular file");
    if (stat.size > MAX_LINE_COUNT_BYTES) throw new Error("line-count file exceeds the read bound");
    const buffer = Buffer.alloc(64 * 1024);
    const chunks: Buffer[] = [];
    let position = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      if (position > MAX_LINE_COUNT_BYTES)
        throw new Error("line-count file exceeds the read bound");
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    return lineCount(Buffer.concat(chunks, position).toString("utf8"));
  } finally {
    await handle.close();
  }
}

/**
 * Verify only values the harness derives from git or the filesystem. A child's
 * section body is deliberately not an input to either check.
 */
export async function verifyRequiredOutputs(
  report: RequiredOutputReport,
  declaration: unknown,
  cwd: string,
  deps: RequiredOutputVerifyDeps = {},
): Promise<RequiredOutputReport> {
  const items = normaliseRequiredOutputs(declaration);
  const checks = [...report.checks];
  for (const item of items) {
    if (item.verify === undefined) continue;
    const index = checks.findIndex((check) => check.name === item.name);
    if (index < 0) continue;
    const previous = checks[index];
    if (previous === undefined) continue;
    try {
      if (item.verify === "changed-files") {
        const actual = await changedFiles(cwd, deps);
        const expected = item.expected;
        const matches =
          expected === undefined || (Array.isArray(expected) && sameStrings(actual, expected));
        checks[index] = {
          ...previous,
          verification: matches ? "verified" : "not-verified",
          value: actual,
          ...(matches
            ? {}
            : {
                problem: "harness diff does not match the declared expectation",
              }),
        };
      } else {
        const actual = await fileLineCount(item, cwd);
        const matches = item.expected === undefined || item.expected === actual;
        checks[index] = {
          ...previous,
          verification: matches ? "verified" : "not-verified",
          value: actual,
          ...(matches
            ? {}
            : {
                problem: `harness read ${String(actual)} lines, expected ${String(item.expected)}`,
              }),
        };
      }
    } catch (err) {
      checks[index] = {
        ...previous,
        verification: "not-verified",
        problem: errorText(err),
      };
    }
  }
  const failed = checks
    .filter((check) => check.verification === "not-verified")
    .map((check) => check.name);
  return {
    ...report,
    checks,
    failed,
    status:
      report.status === "truncated" || failed.length > 0 || report.missing.length > 0
        ? report.status === "truncated"
          ? "truncated"
          : "missing"
        : "complete",
  };
}

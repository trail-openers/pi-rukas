/** Harness-derived verification for the small set of required outputs it can measure itself. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { execp } from "./exec.ts";
import {
  type RequiredOutputItem,
  type RequiredOutputReport,
  normaliseRequiredOutputs,
} from "./required-outputs.ts";

export interface RequiredOutputVerifyDeps {
  run?: (command: string, cwd: string) => Promise<{ stdout: string }>;
  read?: (file: string) => Promise<string>;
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

async function changedFiles(cwd: string, deps: RequiredOutputVerifyDeps): Promise<string[]> {
  const run =
    deps.run ??
    (async (command: string, at: string) =>
      execp(command, {
        // HEAD includes staged as well as unstaged worktree edits.
        argv: ["diff", "--name-only", "HEAD"],
        cwd: at,
        timeout: 30_000,
      }));
  const { stdout } = await run("git", cwd);
  return stdout
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function fileLineCount(
  item: RequiredOutputItem,
  cwd: string,
  deps: RequiredOutputVerifyDeps,
): Promise<number> {
  if (item.path === undefined) throw new Error(`line-count output ${item.name} has no path`);
  const root = path.resolve(cwd);
  const file = path.resolve(root, item.path);
  if (file !== root && !file.startsWith(`${root}${path.sep}`))
    throw new Error(`line-count path escapes the dispatch cwd: ${item.path}`);
  const read = deps.read ?? ((at: string) => readFile(at, "utf8"));
  return lineCount(await read(file));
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
        const actual = await fileLineCount(item, cwd, deps);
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

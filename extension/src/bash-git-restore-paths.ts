/** Path and source-object checks for scoped Git restores. */
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { gitProbeEnv } from "./bash-git-restore-env.ts";

function dynamicPath(word: string): boolean {
  return ["$", "`", "*", "?", "[", "]", "{", "}"].some((ch) => word.includes(ch));
}

/** Whether a word is one literal path rather than a pathspec or an unsafe path shape. */
export function literalPath(path: string): boolean {
  return !(
    path === "" ||
    path === "." ||
    path === ".." ||
    path.endsWith("/") ||
    path.startsWith("~") ||
    /(^|\/)\.\.?(?:\/|$)/.test(path) ||
    path.startsWith(":") ||
    path.includes("\0") ||
    dynamicPath(path)
  );
}

/** The source object type for a literal path, or undefined for an unsafe path. */
export function entryType(path: string, cwd: string, source?: string): string | undefined {
  if (!literalPath(path)) return undefined;
  // The worktree can be missing a file (or a whole directory) after an
  // uncommitted deletion. Ask the source tree, not the basename or stat: a
  // pathspec can recursively match a directory even when it is absent here.
  const revision = source === undefined ? `:${path}` : `${source}:${path}`;
  try {
    return execFileSync("git", ["cat-file", "-t", revision], {
      cwd,
      env: gitProbeEnv(),
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return undefined;
  }
}

/** A scoped restore is safe only when the named source contains exactly that blob. */
export function singleFile(path: string, cwd: string, source?: string, worktree = true): boolean {
  if (!literalPath(path)) return false;
  // A tracked blob can be replaced by a directory in the worktree. Checking
  // only the source would let checkout or restore replace that whole directory
  // and delete unrelated untracked files inside it.
  if (worktree) {
    try {
      if (statSync(resolve(cwd, path)).isDirectory()) return false;
    } catch (err) {
      // Only a missing destination is safe to probe past; other errors fail closed.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return entryType(path, cwd, source) === "blob";
}

/** A branch or commit operand is a checkout target, even if a path has the same name. */
export function resolvesCommit(path: string, cwd: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${path}^{commit}`], {
      cwd,
      env: gitProbeEnv(),
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

export function safeSource(source: string): boolean {
  return (
    source !== "" &&
    !source.startsWith("-") &&
    !source.includes(":") &&
    !/\s/.test(source) &&
    !dynamicPath(source)
  );
}

/** Index-only restores lose no working-tree bytes; every restore names one literal file. */
export function scopedRestore(args: readonly string[], cwd: string): boolean {
  const separator = args.indexOf("--");
  const optionEnd = separator < 0 ? args.length : separator;
  const paths = separator < 0 ? [] : args.slice(separator + 1);
  const positional: string[] = [];
  let staged = false;
  let worktree = false;
  let source: string | undefined;
  let valid = true;
  for (let i = 0; i < optionEnd; i++) {
    const word = args[i] ?? "";
    if (word === "--staged") staged = true;
    else if (word === "--worktree") worktree = true;
    else if (word === "--source") {
      source = args[++i];
      if (source === undefined) valid = false;
    } else if (word.startsWith("--source=")) source = word.slice("--source=".length);
    else if (["--quiet", "--ignore-unmatch", "--no-overlay"].includes(word)) {
      // These options do not widen the path list.
    } else if (word.startsWith("-")) valid = false;
    else positional.push(word);
  }
  if (separator < 0) paths.push(...positional);
  else if (positional.length > 0) valid = false;
  if (source !== undefined && !safeSource(source)) valid = false;
  if (staged && (source !== undefined || worktree)) valid = false;
  if (!staged && (source === undefined || separator < 0)) valid = false;
  return (
    valid &&
    paths.length === 1 &&
    singleFile(paths[0] ?? "", cwd, staged ? undefined : source, !staged)
  );
}

/** Only an explicitly messaged stash is recoverable without hiding a path list or untracked files. */
export function safeStash(args: readonly string[]): boolean {
  const operation = args[0];
  if (operation === "list" || operation === "show") return true;
  if (operation !== "push") return false;
  if (args.length === 2 && (args[1] ?? "").startsWith("--message="))
    return (args[1] ?? "").length > "--message=".length;
  return (
    args.length === 3 && (args[1] === "-m" || args[1] === "--message") && (args[2] ?? "") !== ""
  );
}

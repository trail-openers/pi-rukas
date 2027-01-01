/** Scoped git restore parsing for the destructive-command guard.
 *
 * The older regular expressions in `bash-command-parser.ts` deliberately look
 * for dangerous shapes without understanding argv. This module reads the simple
 * commands those expressions already see, so a single named file can be allowed
 * without accidentally allowing a directory, a path list, or a bare reset.
 */

import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { Segment } from "./bash-api-argv.ts";
import { commandSegments } from "./bash-api-segments.ts";

interface GitCall {
  sub: string;
  args: string[];
  label: string;
  cwd: string;
  unresolved: boolean;
}

export interface GitRestoreScan {
  /** Every restore in the command is index-only or names exactly one safe file. */
  scopedRestoresOnly: boolean;
  /** A restore that is not index-only or does not name exactly one safe file. */
  unsafeRestore?: string;
  /** A checkout that can restore more than the one named file. */
  unsafeCheckout?: string;
  /** A bare reset or stash that can shelve or unstage unrelated work. */
  bareResetOrStash?: string;
  /** An indirect shell command that hides a restore-related git invocation. */
  unsafeIndirect?: string;
}

function dynamicPath(word: string): boolean {
  return ["$", "`", "*", "?", "[", "]", "{", "}"].some((ch) => word.includes(ch));
}

function gitCall(segment: Segment, cwd: string): GitCall | undefined {
  if (segment.program !== "git") return undefined;
  let rest = [...segment.args];
  let directory = cwd;
  let unresolved = segment.unresolved >= 0;
  // Skip git's own global options. A path after -C is not the subcommand, and
  // it also changes where a relative restore path is judged.
  while (rest.length > 0) {
    const word = rest[0] ?? "";
    if (word === "-C" || word === "--work-tree") {
      const next = rest[1];
      if (next !== undefined) {
        directory = resolve(directory, next);
        unresolved ||= dynamicPath(next);
      }
      rest = rest.slice(2);
      continue;
    }
    if (["--git-dir", "-c", "--namespace"].includes(word)) {
      const next = rest[1];
      if (next !== undefined) unresolved ||= dynamicPath(next);
      rest = rest.slice(2);
      continue;
    }
    if (word.startsWith("-C") && word.length > 2) {
      const next = word.slice(2);
      directory = resolve(directory, next);
      unresolved ||= dynamicPath(next);
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("--work-tree=")) {
      const next = word.slice("--work-tree=".length);
      directory = resolve(directory, next);
      unresolved ||= dynamicPath(next);
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("--git-dir=")) {
      unresolved ||= dynamicPath(word.slice("--git-dir=".length));
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("-")) {
      rest = rest.slice(1);
      continue;
    }
    break;
  }
  const sub = rest[0];
  return sub === undefined
    ? undefined
    : {
        sub,
        args: rest.slice(1),
        label: ["git", ...segment.args].join(" "),
        cwd: directory,
        unresolved,
      };
}

function callsFromCommand(command: string, cwd = process.cwd()): GitCall[] {
  const calls: GitCall[] = [];
  let directory = cwd;
  let directoryUnresolved = false;
  for (const segment of commandSegments(command, (word) => word)) {
    if (segment.program === "cd") {
      const separator = segment.args.indexOf("--");
      const target =
        separator >= 0
          ? segment.args[separator + 1]
          : segment.args.find((word) => word === "-" || !word.startsWith("-"));
      directoryUnresolved = target === undefined ? false : dynamicPath(target);
      directory =
        target === undefined
          ? (process.env.HOME ?? directory)
          : target === "-"
            ? (process.env.OLDPWD ?? directory)
            : resolve(directory, target);
      continue;
    }
    // These programs can execute another command line. Do not let a quoted or
    // nested git restore disappear behind the outer program name.
    if (
      ["eval", "find", "xargs", "watch", "parallel"].includes(segment.program) &&
      /\bgit\b.*\b(?:checkout|restore|reset|stash|clean)\b/.test(segment.args.join(" "))
    ) {
      calls.push({
        sub: "indirect",
        args: segment.args,
        label: `${segment.program} ${segment.args.join(" ")}`,
        cwd: directory,
        unresolved: true,
      });
      continue;
    }
    const call = gitCall(segment, directory);
    if (call !== undefined) {
      if (directoryUnresolved) call.unresolved = true;
      calls.push(call);
    }
  }
  return calls;
}

/** A path is safe for the single-file restore form only when it is literal and file-like. */
function singleFile(path: string, cwd: string): boolean {
  if (
    path === "" ||
    path === "." ||
    path === ".." ||
    path.endsWith("/") ||
    path.startsWith("~") ||
    /(^|\/)\.\.?(?:\/|$)/.test(path) ||
    path.startsWith(":") ||
    path.includes("\0") ||
    dynamicPath(path)
  )
    return false;
  const basename = path.split("/").pop() ?? "";
  try {
    return !statSync(resolve(cwd, path)).isDirectory();
  } catch (err) {
    // A path absent from the worktree can still be restored from the commit.
    // An extensionless absent path is ambiguous (it may name a directory), so
    // refuse it; a dotted filename is still a valid single-file restore.
    return (err as { code?: string }).code === "ENOENT" && basename.includes(".");
  }
}

function safeSource(source: string): boolean {
  return (
    source !== "" &&
    !source.startsWith("-") &&
    !source.includes(":") &&
    !/\s/.test(source) &&
    !dynamicPath(source)
  );
}

/** Index-only restores lose no working-tree bytes; every restore names one literal file. */
function scopedRestore(args: readonly string[], cwd: string): boolean {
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
  return valid && paths.length === 1 && singleFile(paths[0] ?? "", cwd);
}

/** Only an explicitly messaged stash is recoverable without hiding a path list or untracked files. */
function safeStash(args: readonly string[]): boolean {
  const operation = args[0];
  if (operation === "list" || operation === "show") return true;
  if (operation !== "push") return false;
  if (args.length === 2 && (args[1] ?? "").startsWith("--message="))
    return (args[1] ?? "").length > "--message=".length;
  return (
    args.length === 3 && (args[1] === "-m" || args[1] === "--message") && (args[2] ?? "") !== ""
  );
}

/** Scan every simple command once for all restore-related refusal decisions. */
export function scanGitRestore(command: string, cwd = process.cwd()): GitRestoreScan {
  const calls = callsFromCommand(command, cwd);
  const restores = calls.filter((call) => call.sub === "restore");
  const invalidRestore = restores.find(
    (call) => call.unresolved || !scopedRestore(call.args, call.cwd),
  );
  let unsafeRestore =
    invalidRestore?.label ?? (restores.length > 1 ? (restores[1]?.label ?? undefined) : undefined);
  let checkoutPathCount = 0;
  let unsafeCheckout: string | undefined;
  let bareResetOrStash: string | undefined;
  // commandSegments deliberately unwraps substitutions as separate commands. If a
  // restore-related git call is present anywhere, an unread substitution in the
  // same command is not safe to vouch for; this also covers nested `sh -c`.
  let unsafeIndirect =
    /\$\(|`/.test(command) &&
    calls.some((call) => ["checkout", "restore", "reset", "stash", "clean"].includes(call.sub))
      ? command
      : undefined;
  for (const call of calls) {
    if (call.sub === "indirect") {
      unsafeIndirect ??= call.label;
      continue;
    }
    if (call.sub === "checkout") {
      const args = call.args;
      const separator = args.indexOf("--");
      const force = args.some((word) => word === "-f" || word === "--force");
      if (separator < 0) {
        if (call.unresolved || force || args.includes(".")) unsafeCheckout ??= call.label;
        continue;
      }
      checkoutPathCount++;
      const before = args.slice(0, separator);
      const paths = args.slice(separator + 1);
      const sources = before.filter((word) => !word.startsWith("-"));
      const hasSource = sources.length === 1 && safeSource(sources[0] ?? "");
      const safeOptions = before
        .filter((word) => word.startsWith("-"))
        .every((word) => word === "-q" || word === "--quiet");
      const branchCreation = before.some(
        (word) => word === "-b" || word === "-B" || word === "--orphan",
      );
      if (
        call.unresolved ||
        force ||
        branchCreation ||
        !safeOptions ||
        checkoutPathCount > 1 ||
        !hasSource ||
        paths.length !== 1 ||
        !singleFile(paths[0] ?? "", call.cwd)
      )
        unsafeCheckout ??= call.label;
    } else if (call.sub === "reset") {
      // A soft reset leaves the index and working tree alone. Every other
      // reset form can move the index or the tree and is not a mutant restore.
      if (call.unresolved || !call.args.includes("--soft") || call.args.includes("--mixed"))
        bareResetOrStash ??= call.label;
    } else if (call.sub === "stash") {
      if (call.unresolved || !safeStash(call.args)) bareResetOrStash ??= call.label;
    }
  }
  // A compound command is still one restore operation budget: one checkout
  // plus one restore must not silently become a two-file restore.
  const restoreOperations = calls.filter(
    (call) => call.sub === "restore" || (call.sub === "checkout" && call.args.includes("--")),
  );
  if (restoreOperations.length > 1) unsafeRestore ??= restoreOperations[1]?.label;

  return {
    scopedRestoresOnly:
      restores.length === 1 &&
      restores.every((call) => !call.unresolved && scopedRestore(call.args, call.cwd)),
    ...(unsafeRestore === undefined ? {} : { unsafeRestore }),
    ...(unsafeCheckout === undefined ? {} : { unsafeCheckout }),
    ...(bareResetOrStash === undefined ? {} : { bareResetOrStash }),
    ...(unsafeIndirect === undefined ? {} : { unsafeIndirect }),
  };
}

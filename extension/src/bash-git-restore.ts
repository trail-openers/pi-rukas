/** Scoped git restore parsing for the destructive-command guard.
 *
 * The older regular expressions in `bash-command-parser.ts` deliberately look
 * for dangerous shapes without understanding argv. This module reads the simple
 * commands those expressions already see, so a single named file can be allowed
 * without accidentally allowing a directory, a path list, or a bare reset.
 */

import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { Segment } from "./bash-api-argv.ts";
import { commandSegments } from "./bash-api-segments.ts";

interface GitCall {
  sub: string;
  args: string[];
  label: string;
  cwd: string;
  unresolved: boolean;
  /** A cd may have failed or been scoped to a subshell; path scope is then unknown. */
  cwdUnresolved: boolean;
}

export interface GitRestoreScan {
  /** Every restore in the command is index-only or names exactly one safe file. */
  scopedRestoresOnly: boolean;
  /** A restore that is not index-only or does not name exactly one safe file. */
  unsafeRestore?: string;
  /** A checkout that can restore more than the one named file. */
  unsafeCheckout?: string;
  /** A forced clean that can delete untracked work. */
  unsafeClean?: string;
  /** A bare reset or stash that can shelve or unstage unrelated work. */
  bareResetOrStash?: string;
  /** An indirect shell command that hides a restore-related git invocation. */
  unsafeIndirect?: string;
}

function dynamicPath(word: string): boolean {
  return ["$", "`", "*", "?", "[", "]", "{", "}"].some((ch) => word.includes(ch));
}

const GIT_OPERAND_OPTIONS = new Set([
  "-C",
  "--work-tree",
  "--git-dir",
  "--namespace",
  "-c",
  "--config-env",
  "--super-prefix",
  "--attr-source",
]);

function gitCall(segment: Segment, cwd: string): GitCall | undefined {
  if (segment.program !== "git") return undefined;
  let rest = [...segment.args];
  let directory = cwd;
  let unresolved = segment.unresolved >= 0;
  let treeRedirect = false;
  // Skip git's own global options. A path after -C is not the subcommand, and
  // it also changes where a relative restore path is judged.
  while (rest.length > 0) {
    const word = rest[0] ?? "";
    if (GIT_OPERAND_OPTIONS.has(word)) {
      if (word === "--work-tree" || word === "--git-dir") treeRedirect = true;
      const next = rest[1];
      if (next === undefined) unresolved = true;
      else {
        if (word === "-C" || word === "--work-tree") directory = resolve(directory, next);
        unresolved ||= dynamicPath(next);
      }
      rest = rest.slice(2);
      continue;
    }
    if (
      word.startsWith("--config-env=") ||
      word.startsWith("--super-prefix=") ||
      word.startsWith("--attr-source=")
    ) {
      unresolved ||= dynamicPath(word.slice(word.indexOf("=") + 1));
      rest = rest.slice(1);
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
      treeRedirect = true;
      const next = word.slice("--work-tree=".length);
      directory = resolve(directory, next);
      unresolved ||= dynamicPath(next);
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("--git-dir=")) {
      treeRedirect = true;
      unresolved ||= dynamicPath(word.slice("--git-dir=".length));
      rest = rest.slice(1);
      continue;
    }
    if (word.startsWith("-")) {
      // An unknown global option may consume the next word. Do not mistake that
      // operand for the subcommand and vouch for a restore hidden behind it.
      unresolved = true;
      rest = rest.slice(1);
      continue;
    }
    break;
  }
  const sub = rest[0];
  if (sub === undefined) return undefined;
  if (dynamicPath(sub)) unresolved = true;
  // The source repository and the destination work tree can differ when these
  // options are present. Do not validate a restore against one tree and then
  // apply it to another; read-only commands do not need this refusal.
  if (treeRedirect && ["checkout", "restore", "reset", "stash"].includes(sub)) unresolved = true;
  return {
    sub: dynamicPath(sub) ? "indirect" : sub,
    args: rest.slice(1),
    label: ["git", ...segment.args].join(" "),
    cwd: directory,
    unresolved,
    cwdUnresolved: false,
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
      // A cd is not known to have succeeded, and a subshell cd does not
      // establish the directory of the next outer command. Fail closed for
      // path-sensitive git operations instead of judging the wrong tree.
      directoryUnresolved = true;
      directory =
        target === undefined
          ? (process.env.HOME ?? directory)
          : target === "-"
            ? (process.env.OLDPWD ?? directory)
            : resolve(directory, target);
      continue;
    }
    if (
      dynamicPath(segment.program) &&
      segment.args.some((word) => ["checkout", "restore", "reset", "stash", "clean"].includes(word))
    ) {
      calls.push({
        sub: "indirect",
        args: segment.args,
        label: `${segment.program} ${segment.args.join(" ")}`,
        cwd: directory,
        unresolved: true,
        cwdUnresolved: directoryUnresolved,
      });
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
        cwdUnresolved: directoryUnresolved,
      });
      continue;
    }
    const call = gitCall(segment, directory);
    if (call !== undefined) {
      call.cwdUnresolved = directoryUnresolved;
      calls.push(call);
    }
  }
  return calls;
}

/** Whether a word is one literal path rather than a pathspec or an unsafe path shape. */
function literalPath(path: string): boolean {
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
function entryType(path: string, cwd: string, source?: string): string | undefined {
  if (!literalPath(path)) return undefined;
  // The worktree can be missing a file (or a whole directory) after an
  // uncommitted deletion. Ask the source tree, not the basename or stat: a
  // pathspec can recursively match a directory even when it is absent here.
  const revision = source === undefined ? `:${path}` : `${source}:${path}`;
  try {
    return execFileSync("git", ["cat-file", "-t", revision], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return undefined;
  }
}

/** A scoped restore is safe only when the named source contains exactly that blob. */
function singleFile(path: string, cwd: string, source?: string): boolean {
  return entryType(path, cwd, source) === "blob";
}

/** A branch or commit operand is a checkout target, even if a path has the same name. */
function resolvesCommit(path: string, cwd: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${path}^{commit}`], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch {
    return false;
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
  return valid && paths.length === 1 && singleFile(paths[0] ?? "", cwd, staged ? "HEAD" : source);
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
    (call) => call.unresolved || call.cwdUnresolved || !scopedRestore(call.args, call.cwd),
  );
  let unsafeRestore =
    invalidRestore?.label ?? (restores.length > 1 ? (restores[1]?.label ?? undefined) : undefined);
  let checkoutPathCount = 0;
  let unsafeCheckout: string | undefined;
  let unsafeClean: string | undefined;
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
    if (
      call.sub === "indirect" ||
      (call.unresolved && !["checkout", "restore", "reset", "stash", "clean"].includes(call.sub))
    ) {
      unsafeIndirect ??= call.label;
      continue;
    }
    if (call.sub === "checkout") {
      const args = call.args;
      const separator = args.indexOf("--");
      const force = args.some((word) => word === "-f" || word === "--force");
      if (separator < 0) {
        const branchCreation = args.some(
          (word) => word === "-b" || word === "-B" || word === "--orphan",
        );
        const operands = args.filter((word) => !word.startsWith("-"));
        const pathspec = args.some((word) => word.startsWith("--pathspec"));
        // Without `--`, git still accepts path arguments. A branch switch has
        // one non-option operand; a tree-ish plus a path, a path list, or an
        // operand naming an index blob/tree is a restore, not a branch switch.
        if (
          call.unresolved ||
          call.cwdUnresolved ||
          force ||
          pathspec ||
          args.includes(".") ||
          (!branchCreation &&
            (operands.length > 1 ||
              operands.some((word) => {
                if (!literalPath(word)) return true;
                const type = entryType(word, call.cwd);
                return (type === "blob" || type === "tree") && !resolvesCommit(word, call.cwd);
              })))
        )
          unsafeCheckout ??= call.label;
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
        call.cwdUnresolved ||
        force ||
        branchCreation ||
        !safeOptions ||
        checkoutPathCount > 1 ||
        !hasSource ||
        paths.length !== 1 ||
        !singleFile(paths[0] ?? "", call.cwd, sources[0])
      )
        unsafeCheckout ??= call.label;
    } else if (call.sub === "reset") {
      // A soft reset leaves the index and working tree alone. Every other
      // reset form can move the index or the tree and is not a mutant restore.
      const optionEnd = call.args.indexOf("--");
      const options = optionEnd < 0 ? call.args : call.args.slice(0, optionEnd);
      const modes = options.filter((word) =>
        ["--soft", "--hard", "--merge", "--keep", "--mixed"].includes(word),
      );
      if (call.unresolved || call.cwdUnresolved || modes.length !== 1 || modes[0] !== "--soft")
        bareResetOrStash ??= call.label;
    } else if (call.sub === "stash") {
      if (call.unresolved || call.cwdUnresolved || !safeStash(call.args))
        bareResetOrStash ??= call.label;
    } else if (call.sub === "clean") {
      const optionEnd = call.args.indexOf("--");
      const options = optionEnd < 0 ? call.args : call.args.slice(0, optionEnd);
      const force = options.some(
        (word) =>
          word === "--force" ||
          (word.startsWith("-") && !word.startsWith("--") && word.slice(1).includes("f")),
      );
      if (call.unresolved || call.cwdUnresolved || force) unsafeClean ??= call.label;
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
      restores.every(
        (call) => !call.unresolved && !call.cwdUnresolved && scopedRestore(call.args, call.cwd),
      ),
    ...(unsafeRestore === undefined ? {} : { unsafeRestore }),
    ...(unsafeCheckout === undefined ? {} : { unsafeCheckout }),
    ...(unsafeClean === undefined ? {} : { unsafeClean }),
    ...(bareResetOrStash === undefined ? {} : { bareResetOrStash }),
    ...(unsafeIndirect === undefined ? {} : { unsafeIndirect }),
  };
}

/** Read-only Git subcommand policy for headless ask children. */

import path from "node:path";
import { hasLongOptionPrefix, longOptionIsPrefix, optionName } from "./ask-command-options.ts";
import { isInside, safeResolve } from "./write-fence-path.ts";

const GIT_READ_COMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "ls-files",
  "ls-tree",
  "rev-parse",
  "rev-list",
  "merge-base",
  "shortlog",
  "blame",
  "cat-file",
  "check-ignore",
  "describe",
  "name-rev",
  "for-each-ref",
  "show-ref",
]);
const GIT_GLOBAL_VALUE_OPTIONS = new Set(["-C", "--git-dir", "--work-tree"]);
const GIT_GLOBAL_FLAGS = new Set(["--no-pager", "--no-replace-objects", "--literal-pathspecs"]);
const GIT_FSMONITOR_COMMANDS = new Set(["status", "diff", "ls-files", "blame", "check-ignore"]);
const GIT_DIFF_COMMANDS = new Set(["diff", "log", "show", "blame"]);
const BRANCH_VALUE_OPTIONS = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--sort",
  "--format",
]);
const BRANCH_READ_FLAGS = new Set([
  "--list",
  "--all",
  "--remotes",
  "--show-current",
  "--verbose",
  "--ignore-case",
  "--no-ignore-case",
  "--count",
  "--no-color",
  "--no-column",
  "--color",
  "--column",
]);
const TAG_VALUE_OPTIONS = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--sort",
  "--format",
  "--points-at",
]);
const CONFIG_READ_FLAGS = new Set(["--get", "--get-all", "--get-regexp", "--list", "-l"]);
const CONFIG_WRITE_FLAGS = new Set([
  "--add",
  "--replace-all",
  "--unset",
  "--unset-all",
  "--rename-section",
  "--remove-section",
  "--edit",
  "-e",
]);
const CONFIG_READ_MODIFIERS = new Set([
  "--global",
  "--system",
  "--local",
  "--file",
  "--includes",
  "--no-includes",
  "--show-origin",
  "--show-scope",
  "--null",
  "--name-only",
  "--type",
  "--default",
  "--fixed-value",
  "--regexp",
  "--basic",
  "--extended",
  "--perl-regexp",
]);
const REMOTE_GET_URL_READ_OPTIONS = new Set(["--all", "--push"]);
const REMOTE_SHOW_READ_OPTIONS = new Set(["-n", "--no-update", "--verbose"]);
const SYMBOLIC_REF_READ_OPTIONS = new Set(["-q", "--quiet", "-s", "--short"]);
const CAT_FILE_READ_OPTIONS = [
  "--batch",
  "--batch-check",
  "--batch-all-objects",
  "--buffer",
  "--unordered",
  "--stdin",
];

function hasGitOption(args: readonly string[], name: string): boolean {
  const end = args.indexOf("--");
  return args.slice(0, end === -1 ? args.length : end).includes(name);
}

/** Repository-selection options may only name the checkout the child was given. */
function gitLocationInsideCwd(value: string): boolean {
  if (value === "") return false;
  const cwd = safeResolve(process.cwd());
  const resolved = safeResolve(path.isAbsolute(value) ? value : path.resolve(process.cwd(), value));
  return cwd !== undefined && resolved !== undefined && isInside(resolved, cwd);
}

function hasUnsafeDiffOption(args: readonly string[]): boolean {
  return args.some(
    (arg) =>
      arg === "--ext-diff" ||
      arg === "--textconv" ||
      arg.startsWith("--out") ||
      arg.startsWith("--ext-") ||
      arg.startsWith("--textc"),
  );
}

function hasDangerousOption(args: readonly string[]): boolean {
  return hasLongOptionPrefix(args, [
    "--out",
    "--ext-diff",
    "--textconv",
    "--exec-path",
    "--config-env",
    "--attr-source",
  ]);
}

function catFileReadOnly(args: readonly string[]): boolean {
  return (
    args.every((arg) => {
      if (arg === "-p" || arg === "-h") return true;
      if (!arg.startsWith("--")) return true;
      return CAT_FILE_READ_OPTIONS.some((full) => longOptionIsPrefix(arg, full));
    }) && !hasLongOptionPrefix(args, ["--filters", "--textconv", "--path"])
  );
}

/** Whether the argv after `git` is restricted to non-mutating inspection. */
export function askGitReadOnly(args: readonly string[]): boolean {
  if (args[0] === "--version" || args[0] === "--help" || args[0] === "-h") return true;
  let at = 0;
  let fsmonitorDisabled = false;
  while (at < args.length) {
    const word = args[at] ?? "";
    if (word === "-c") {
      if (args[at + 1] !== "core.fsmonitor=false") return false;
      fsmonitorDisabled = true;
      at += 2;
      continue;
    }
    if (GIT_GLOBAL_VALUE_OPTIONS.has(word)) {
      if (at + 1 >= args.length || !gitLocationInsideCwd(args[at + 1] ?? "")) return false;
      at += 2;
      continue;
    }
    if (GIT_GLOBAL_FLAGS.has(word)) {
      at += 1;
      continue;
    }
    if (word.startsWith("-")) return false;
    break;
  }
  const command = args[at];
  if (command === undefined) return true;
  const rest = args.slice(at + 1);
  if (GIT_READ_COMMANDS.has(command)) {
    if (GIT_FSMONITOR_COMMANDS.has(command) && !fsmonitorDisabled) return false;
    if (command === "cat-file") return catFileReadOnly(rest);
    if (hasDangerousOption(rest) || hasUnsafeDiffOption(rest)) return false;
    if (
      GIT_DIFF_COMMANDS.has(command) &&
      (!hasGitOption(rest, "--no-ext-diff") || !hasGitOption(rest, "--no-textconv"))
    )
      return false;
    return true;
  }
  if (command === "branch") return askBranch(rest);
  if (command === "tag") return askTag(rest);
  if (command === "config") return askConfig(rest);
  if (command === "remote") return askRemote(rest);
  if (command === "worktree") return rest[0] === "list";
  if (command === "stash") {
    if (rest[0] !== "list" && rest[0] !== "show") return false;
    const stashArgs = rest.slice(1);
    // Both subcommands accept log/diff options. In particular, `stash list`
    // accepts `--output` and patch output just like `git log`.
    return (
      !hasDangerousOption(stashArgs) &&
      !hasUnsafeDiffOption(stashArgs) &&
      hasGitOption(stashArgs, "--no-ext-diff") &&
      hasGitOption(stashArgs, "--no-textconv")
    );
  }
  if (command === "submodule") return rest[0] === "status" && fsmonitorDisabled;
  if (command === "symbolic-ref") {
    const operands = rest.filter((arg) => !arg.startsWith("-"));
    return (
      operands.length === 1 &&
      rest.every((arg) => {
        const name = optionName(arg);
        return !arg.startsWith("-") || SYMBOLIC_REF_READ_OPTIONS.has(name);
      })
    );
  }
  return false;
}

function askBranch(args: readonly string[]): boolean {
  let listing = args.length === 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const name = optionName(arg);
    if (BRANCH_VALUE_OPTIONS.has(name)) {
      if (!arg.includes("=")) {
        if (i + 1 >= args.length) return false;
        i += 1;
      }
      if (!["--sort", "--format", "--color", "--column"].includes(name)) listing = true;
      continue;
    }
    if (BRANCH_READ_FLAGS.has(name)) {
      if (
        name !== "--verbose" &&
        name !== "--ignore-case" &&
        name !== "--no-ignore-case" &&
        name !== "--count" &&
        name !== "--no-color" &&
        name !== "--no-column" &&
        name !== "--color" &&
        name !== "--column"
      )
        listing = true;
      continue;
    }
    if (arg.startsWith("-")) {
      const flags = arg.slice(1);
      if (flags.length > 0 && [...flags].every((flag) => "arvlVqV".includes(flag))) {
        // -v/-vv only change listing verbosity; a following word is a new branch.
        if (/[arl]/.test(flags)) listing = true;
        continue;
      }
      return false;
    }
    if (!listing) return false;
  }
  return true;
}

function askTag(args: readonly string[]): boolean {
  let listing = args.length === 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const name = optionName(arg);
    if (name === "-l" || name === "--list") {
      listing = true;
      continue;
    }
    if (TAG_VALUE_OPTIONS.has(name)) {
      if (!arg.includes("=")) {
        if (i + 1 >= args.length) return false;
        i += 1;
      }
      if (!["--sort", "--format"].includes(name)) listing = true;
      continue;
    }
    if (arg.startsWith("-")) {
      if (arg === "-n" || arg.startsWith("-n")) continue;
      return false;
    }
    if (!listing) return false;
  }
  return true;
}

function askConfig(args: readonly string[]): boolean {
  if (args.some((arg) => CONFIG_WRITE_FLAGS.has(optionName(arg)))) return false;
  const reads = args.some((arg) => CONFIG_READ_FLAGS.has(optionName(arg)));
  return (
    reads &&
    args.every((arg) => {
      const name = optionName(arg);
      return !arg.startsWith("-") || CONFIG_READ_FLAGS.has(name) || CONFIG_READ_MODIFIERS.has(name);
    })
  );
}

function askRemote(args: readonly string[]): boolean {
  if (args.length === 0) return true;
  if (args[0] === "-v" || args[0] === "--verbose") return askRemote(args.slice(1));
  const command = args[0];
  if (command === "get-url") {
    return args.slice(1).every((arg) => {
      const name = optionName(arg);
      return !arg.startsWith("-") || REMOTE_GET_URL_READ_OPTIONS.has(name);
    });
  }
  if (command === "show") {
    const rest = args.slice(1);
    return (
      rest.some((arg) => arg === "-n" || arg === "--no-update") &&
      rest.every((arg) => {
        const name = optionName(arg);
        return !arg.startsWith("-") || REMOTE_SHOW_READ_OPTIONS.has(name);
      })
    );
  }
  return false;
}

/**
 * Read-only command policy for the headless ask child. The reviewer guard
 * already judges filesystem write positions; git ref updates need a command
 * policy of their own because they name no filesystem path.
 */

import path from "node:path";
import { simpleCommands, unwrap } from "./bash-destructive-write.ts";

/** Environment marker stamped only on a headless ask child. */
export const ASK_READ_ONLY_ENV = "PI_ENSEMBLE_ASK_READ_ONLY";
export { askBashReadOnly } from "./ask-read-only-bash.ts";

const MAX_DEPTH = 4;
const MUTATING_LONG_OPTIONS = new Set([
  "--delete",
  "--move",
  "--rename",
  "--copy",
  "--set-upstream",
  "--set-upstream-to",
  "--unset-upstream",
  "--edit-description",
  "--prune",
  "--track",
  "--no-track",
]);
const READ_ONLY_LONG_OPTIONS = new Set([
  "--list",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--show-current",
  "--sort",
  "--format",
  "--color",
  "--column",
  "--all",
  "--remotes",
  "--verbose",
  "--ignore-case",
  "--no-ignore-case",
]);
// Single-dash long options used by git branch. The short write flags are
// d/D/m/M/c/C/u; other single-dash words are read-only unless they contain one.
const READ_ONLY_SHORT_OPTIONS = new Set(["a", "r", "v", "vv", "l", "count", "color"]);
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "script"]);

function optionName(arg: string): string {
  return arg.startsWith("--") ? (arg.split("=", 1)[0] ?? arg) : arg;
}

function mutatingBranchOption(arg: string): boolean {
  if (arg.startsWith("--")) return MUTATING_LONG_OPTIONS.has(optionName(arg));
  if (!arg.startsWith("-") || arg === "-") return false;
  const flags = arg.slice(1);
  if (READ_ONLY_SHORT_OPTIONS.has(flags)) return false;
  return /[dDmMcCu]/.test(flags);
}

function readOnlyBranchOption(arg: string): boolean {
  if (arg.startsWith("--")) return READ_ONLY_LONG_OPTIONS.has(optionName(arg));
  return arg.startsWith("-") && READ_ONLY_SHORT_OPTIONS.has(arg.slice(1));
}

// Global options which consume a separate word before git's subcommand.
const GIT_GLOBAL_VALUE_OPTIONS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--exec-path",
  "--config-env",
  "--attr-source",
]);

interface GitInvocation {
  command: string;
  args: readonly string[];
}

function gitInvocation(argv: readonly string[]): GitInvocation | undefined {
  let at = 0;
  if (path.basename(argv[at] ?? "") === "oo") at += 1;
  if (path.basename(argv[at] ?? "") !== "git") return undefined;
  at += 1;
  while (at < argv.length) {
    const word = argv[at] ?? "";
    if (GIT_GLOBAL_VALUE_OPTIONS.has(word)) {
      at += 2;
      continue;
    }
    if (word.startsWith("-")) {
      at += 1;
      continue;
    }
    return { command: word, args: argv.slice(at + 1) };
  }
  return undefined;
}

function createsBranchOption(arg: string, shortFlags: string): boolean {
  if (arg === "--orphan") return true;
  if (!arg.startsWith("-") || arg.startsWith("--")) return false;
  return [...arg.slice(1)].some((flag) => shortFlags.includes(flag));
}

function gitWriteInArgv(argv: readonly string[]): boolean {
  const invocation = gitInvocation(argv);
  if (invocation === undefined) return false;
  const { command, args } = invocation;
  if (command === "checkout" || command === "switch") {
    const shortFlags = command === "checkout" ? "bB" : "cC";
    return args.some((arg) => createsBranchOption(arg, shortFlags));
  }
  if (command !== "branch") return false;
  if (args.some(mutatingBranchOption)) return true;
  const hasPositional = args.some((arg) => arg !== "" && !arg.startsWith("-"));
  // A positional word is a new branch name unless a read-only listing or
  // filtering option gives that word a different meaning.
  return hasPositional && !args.some(readOnlyBranchOption);
}

/** Whether a command changes git refs or HEAD for a read-only ask child. */
export function askGitBranchWrite(command: string, depth = 0): boolean {
  if (depth > MAX_DEPTH) return command.includes("git");
  for (const words of simpleCommands(command)) {
    const { argv, split } = unwrap(words);
    if (split !== undefined) {
      if (askGitBranchWrite(split.join(" "), depth + 1)) return true;
      continue;
    }
    if (gitWriteInArgv(argv)) return true;
    const head = path.basename(argv[0] ?? "");
    if (head === "eval") {
      if (argv.length > 1 && askGitBranchWrite(argv.slice(1).join(" "), depth + 1)) return true;
      continue;
    }
    if (SHELLS.has(head)) {
      const bodyAt = argv.findIndex(
        (word, index) => index > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(word),
      );
      const body = bodyAt >= 0 ? argv[bodyAt + 1] : undefined;
      if (body !== undefined && askGitBranchWrite(body, depth + 1)) return true;
    }
    if (head === "find") {
      for (let i = 0; i < argv.length; i += 1) {
        if (!FIND_EXEC.has(argv[i] ?? "")) continue;
        const end = argv.findIndex((word, index) => index > i && (word === ";" || word === "+"));
        const body = argv.slice(i + 1, end < 0 ? undefined : end).join(" ");
        if (askGitBranchWrite(body, depth + 1)) return true;
      }
    }
  }
  return false;
}

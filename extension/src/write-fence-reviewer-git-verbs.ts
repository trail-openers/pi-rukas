/**
 * write-fence-reviewer-git-verbs — which git invocations move a ref.
 *
 * The command walker in write-fence-reviewer-git.ts owns shell nesting. This
 * leaf owns git's global options and the read/mutate distinction, so the two
 * concerns stay below the repository's source-file cap without changing the
 * refusal vocabulary or the lexer used by either side.
 */

import { READ_ONLY_GIT } from "./write-fence-bash-git.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import { commandName, operands } from "./write-fence-bash-split.ts";

const VALUE_GLOBAL_OPTIONS = new Set([
  "-C",
  "--git-dir",
  "--work-tree",
  "-c",
  "--namespace",
  "--config-env",
]);

export interface GitCall {
  subcommand: string;
  args: Word[];
}

/** Read git's global options and return its subcommand and remaining words. */
export function gitCall(words: Word[]): GitCall | undefined {
  if (commandName(words[0]?.text ?? "") !== "git") return undefined;
  let k = 1;
  while (k < words.length) {
    const word = words[k];
    if (word === undefined) break;
    const text = word.text;
    if (text === "--") {
      k++;
      break;
    }
    if (VALUE_GLOBAL_OPTIONS.has(text)) {
      if (words[k + 1] === undefined) return { subcommand: "git", args: [] };
      k += 2;
      continue;
    }
    if (
      (text.startsWith("-C") && text.length > 2) ||
      text.startsWith("--git-dir=") ||
      text.startsWith("--work-tree=") ||
      (text.startsWith("-c") && text.length > 2) ||
      text.startsWith("--namespace=") ||
      text.startsWith("--config-env=")
    ) {
      k++;
      continue;
    }
    if (text.startsWith("-")) {
      k++;
      continue;
    }
    break;
  }
  const subcommand = words[k]?.text;
  return subcommand === undefined ? undefined : { subcommand, args: words.slice(k + 1) };
}

const BRANCH_READ_OPTIONS = new Set([
  "-l",
  "--list",
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "--verbose",
  "--show-current",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
]);
const TAG_READ_OPTIONS = new Set([
  "-l",
  "--list",
  "-n",
  "--list",
  "-v",
  "--verify",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
]);

function readOnlyNamed(args: Word[], options: ReadonlySet<string>): boolean {
  if (args.length === 0) return true;
  let listing = false;
  for (const arg of args) {
    const text = arg.text;
    const longOption = [...options].find(
      (option) => option.startsWith("--") && text.startsWith(`${option}=`),
    );
    if (options.has(text) || longOption !== undefined) {
      listing = true;
      continue;
    }
    // -vv and -n5 are the attached spellings of the read-only verbose and
    // note-count options; other clusters still fail closed.
    if ((options.has("-v") && /^-v+$/.test(text)) || (options.has("-n") && /^-n\d+$/.test(text))) {
      listing = true;
      continue;
    }
    if (text.startsWith("-") || !listing) return false;
  }
  return true;
}

/** The first non-option operand, skipping options that take a separate value. */
function firstOperand(args: Word[], valued: ReadonlySet<string> = new Set()): string | undefined {
  let options = true;
  for (let k = 0; k < args.length; k++) {
    const text = args[k]?.text ?? "";
    if (options && text === "--") {
      options = false;
      continue;
    }
    if (options && text.startsWith("-") && text !== "-") {
      if (valued.has(text)) k++;
      continue;
    }
    return text;
  }
  return undefined;
}

const CHECKOUT_VALUE_OPTIONS = new Set(["--pathspec-from-file"]);

// Help is an option only when it is not the value of an earlier option. An
// unknown option makes the help test fail closed rather than trusting it.
const HELP_VALUE_OPTIONS = new Set([
  "-m",
  "--message",
  "-F",
  "--file",
  "-b",
  "-B",
  "--branch",
  "--orphan",
  "--pathspec-from-file",
  "--conflict",
  "-c",
  "-C",
  "--contains",
  "--no-contains",
  "--points-at",
  "--sort",
  "--format",
  "--local-user",
  "--reuse-message",
  "--reedit-message",
  "-t",
  "--template",
]);
const HELP_BOOLEAN_OPTIONS = new Set([
  "-a",
  "--all",
  "-v",
  "--verbose",
  "-q",
  "--quiet",
  "-l",
  "--list",
  "-r",
  "--remotes",
  "--show-current",
  "--no-guess",
  "--guess",
  "--detach",
]);

function helpRequested(args: Word[]): boolean {
  let ambiguous = false;
  for (let k = 0; k < args.length; k++) {
    const text = args[k]?.text ?? "";
    if (text === "--" || !text.startsWith("-") || text === "-") return false;
    if (text === "-h" || text === "--help") return !ambiguous;
    if (HELP_VALUE_OPTIONS.has(text)) {
      k++;
      continue;
    }
    if (HELP_BOOLEAN_OPTIONS.has(text) || /^--[A-Za-z0-9-]+=/.test(text)) continue;
    ambiguous = true;
  }
  return false;
}

function checkoutMovesHead(args: Word[]): boolean {
  const separator = args.findIndex((arg) => arg.text === "--");
  const before = separator < 0 ? args : args.slice(0, separator);
  if (
    before.some(
      (arg) =>
        ["-b", "-B", "--branch", "--orphan", "--detach"].includes(arg.text) ||
        /^-[bB].+/.test(arg.text) ||
        arg.text.startsWith("--branch=") ||
        arg.text.startsWith("--orphan="),
    )
  ) {
    return true;
  }
  if (separator < 0) return true;
  // With no branch or HEAD-moving option before `--`, this is a path-only
  // checkout. A branch operand before `--` still moves HEAD.
  return firstOperand(before, CHECKOUT_VALUE_OPTIONS) !== undefined;
}

function stashMovesRef(args: Word[]): boolean {
  const first = firstOperand(args, new Set(["-m", "--message"]));
  return first !== "list" && first !== "show";
}

/** Known git operations which do not move a ref (they may write files or the index). */
const NON_REF_GIT = new Set([
  "add",
  "archive",
  "bundle",
  "checkout-index",
  "config",
  "count-objects",
  "fast-export",
  "for-each-ref",
  "format-patch",
  "fsck",
  "gc",
  "hash-object",
  "help",
  "index-pack",
  "merge-index",
  "mktree",
  "mv",
  "prune",
  "repack",
  "rm",
  "read-tree",
  "request-pull",
  "restore",
  "show-branch",
  "show-index",
  "unpack-objects",
  "update-index",
  "update-server-info",
  "verify-pack",
  "version",
  "whatchanged",
]);

const HELPABLE_GIT = new Set([
  ...READ_ONLY_GIT,
  ...NON_REF_GIT,
  "branch",
  "tag",
  "checkout",
  "switch",
  "stash",
  "reflog",
  "symbolic-ref",
  "bisect",
  "notes",
  "replace",
  "remote",
  "worktree",
  "submodule",
  "apply",
  "commit",
  "reset",
  "am",
  "cherry-pick",
  "rebase",
  "merge",
  "push",
  "fetch",
  "pull",
  "update-ref",
  "commit-tree",
  "pack-refs",
  "filter-branch",
]);

export function movesRef(call: GitCall): boolean {
  const { subcommand, args } = call;
  if (HELPABLE_GIT.has(subcommand) && helpRequested(args)) return false;
  if (subcommand === "branch") return !readOnlyNamed(args, BRANCH_READ_OPTIONS);
  if (subcommand === "tag") return !readOnlyNamed(args, TAG_READ_OPTIONS);
  if (subcommand === "checkout") return checkoutMovesHead(args);
  if (subcommand === "switch") return true;
  if (subcommand === "stash") return stashMovesRef(args);
  if (subcommand === "reflog") {
    const first = firstOperand(args);
    return first !== undefined && first !== "show" && first !== "exists";
  }
  if (subcommand === "symbolic-ref") {
    return (
      args.some(
        (arg) => ["-d", "--delete"].includes(arg.text) || arg.text.startsWith("--delete="),
      ) || operands(args).length >= 2
    );
  }
  if (subcommand === "bisect") {
    const first = firstOperand(args);
    return first !== undefined && !["log", "view", "help", "terms"].includes(first);
  }
  if (subcommand === "notes") {
    const first = firstOperand(args, new Set(["--ref", "-r"]));
    return first !== undefined && !["list", "show", "help", "get-ref"].includes(first);
  }
  if (subcommand === "replace") {
    return args.length > 0 && !args.some((arg) => arg.text === "-l" || arg.text === "--list");
  }
  if (subcommand === "remote") {
    const first = firstOperand(args);
    if (first === "prune" && args.some((arg) => ["-n", "--dry-run"].includes(arg.text)))
      return false;
    return (
      first !== undefined &&
      ["rename", "remove", "rm", "prune", "set-head", "update"].includes(first)
    );
  }
  if (subcommand === "worktree") return firstOperand(args) === "add";
  if (subcommand === "submodule") {
    const first = firstOperand(args);
    return first !== undefined && ["add", "update", "foreach"].includes(first);
  }
  if (subcommand === "apply") {
    return args.some((arg) => ["--index", "--cached", "--3way"].includes(arg.text));
  }
  // Unknown names fail closed: a configured alias can hide any ref-moving
  // subcommand behind an otherwise ordinary `git <name>` invocation.
  return !READ_ONLY_GIT.has(subcommand) && !NON_REF_GIT.has(subcommand);
}

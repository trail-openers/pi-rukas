/** Read-only shell command policy for headless ask children. */

import path from "node:path";
import { simpleCommands } from "./bash-destructive-write.ts";

const SAFE_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "wc",
  "uniq",
  "cut",
  "paste",
  "column",
  "ls",
  "rg",
  "grep",
  "which",
  "file",
  "stat",
  "du",
  "df",
  "basename",
  "dirname",
  "pwd",
  "true",
  "false",
  "test",
  "[",
  "echo",
  "printf",
]);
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
const FIND_WRITE_OPTIONS = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprintf",
  "-fprint",
  "-fprint0",
]);
const BRANCH_VALUE_OPTIONS = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--sort",
  "--format",
  "--color",
  "--column",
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
const UNIQ_VALUE_OPTIONS = new Set([
  "-f",
  "--skip-fields",
  "-s",
  "--skip-chars",
  "-w",
  "--check-chars",
]);

const base = (word: string): string => path.basename(word);
const optionName = (word: string): string => word.split("=", 1)[0] ?? word;

/** GNU accepts unique long-option prefixes; judge those prefixes as the full option. */
function longOptionIsPrefix(arg: string, full: string): boolean {
  if (!arg.startsWith("--") || arg === "--") return false;
  const name = optionName(arg);
  return name.length > 2 && full.startsWith(name);
}

function hasLongOptionPrefix(args: readonly string[], fullNames: readonly string[]): boolean {
  return args.some((arg) => fullNames.some((full) => longOptionIsPrefix(arg, full)));
}

function hasShortOption(args: readonly string[], chars: string): boolean {
  return args.some(
    (arg) =>
      arg.startsWith("-") &&
      !arg.startsWith("--") &&
      [...arg.slice(1)].some((char) => chars.includes(char)),
  );
}

function hasGitOption(args: readonly string[], name: string): boolean {
  const end = args.indexOf("--");
  return args.slice(0, end === -1 ? args.length : end).includes(name);
}

function askGit(args: readonly string[]): boolean {
  if (args[0] === "--version" || args[0] === "--help" || args[0] === "-h") return true;
  let at = 0;
  while (at < args.length) {
    const word = args[at] ?? "";
    if (GIT_GLOBAL_VALUE_OPTIONS.has(word)) {
      if (at + 1 >= args.length) return false;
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
    if (
      rest.some(
        (arg) =>
          arg === "--ext-diff" ||
          arg === "--textconv" ||
          arg.startsWith("--out") ||
          arg.startsWith("--ext-") ||
          arg.startsWith("--textc"),
      ) ||
      (command === "cat-file" && hasLongOptionPrefix(rest, ["--filters"]))
    )
      return false;
    // Repository config can name an external diff or textconv helper even when
    // the command has no explicit helper flag. Require both opt-outs for diffs.
    if (command === "diff")
      return hasGitOption(rest, "--no-ext-diff") && hasGitOption(rest, "--no-textconv");
    return true;
  }
  if (command === "branch") return askBranch(rest);
  if (command === "tag") return askTag(rest);
  if (command === "config") return askConfig(rest);
  if (command === "remote") return askRemote(rest);
  if (command === "worktree") return rest[0] === "list";
  if (command === "stash") return rest[0] === "list" || rest[0] === "show";
  if (command === "submodule") return rest[0] === "status";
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
      if (name !== "--sort" && name !== "--format" && name !== "--color" && name !== "--column")
        listing = true;
      continue;
    }
    if (BRANCH_READ_FLAGS.has(name)) {
      if (
        name !== "--verbose" &&
        name !== "--ignore-case" &&
        name !== "--no-ignore-case" &&
        name !== "--count" &&
        name !== "--no-color" &&
        name !== "--no-column"
      )
        listing = true;
      continue;
    }
    if (arg.startsWith("-")) {
      const flags = arg.slice(1);
      if (flags.length > 0 && [...flags].every((flag) => "arvlVqV".includes(flag))) {
        if (/[arvlV]/.test(flags)) listing = true;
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
      listing = true;
      continue;
    }
    if (arg.startsWith("-")) {
      if (
        arg === "-n" ||
        arg.startsWith("-n") ||
        arg === "--contains" ||
        arg === "--no-contains" ||
        arg === "--merged" ||
        arg === "--no-merged"
      )
        continue;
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

function askVipune(args: readonly string[]): boolean {
  if (
    args.some(
      (arg) =>
        arg === "--db-path" ||
        arg.startsWith("--db-path=") ||
        arg === "--repair" ||
        arg.startsWith("--repair="),
    )
  )
    return false;
  const verb = args[0];
  if (
    verb === undefined ||
    verb === "--help" ||
    verb === "-h" ||
    verb === "--version" ||
    verb === "-v"
  ) {
    return true;
  }
  if (verb.startsWith("-")) return false;
  return [
    "search",
    "get",
    "list",
    "validate",
    "doctor",
    "version",
    "recall",
    "patterns",
    "help",
  ].includes(verb);
}

function askUniq(args: readonly string[]): boolean {
  let operands = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const name = optionName(arg);
    if (UNIQ_VALUE_OPTIONS.has(name)) {
      if (!arg.includes("=")) {
        if (i + 1 >= args.length) return false;
        i += 1;
      }
      continue;
    }
    if (!arg.startsWith("-")) operands += 1;
  }
  // GNU uniq takes an optional OUTPUT operand; only stdin/stdout is read-only.
  return operands <= 1;
}

function askWords(words: readonly string[]): boolean {
  let rest = [...words];
  if (rest.length === 0 || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0] ?? "")) return false;
  for (;;) {
    const head = base(rest[0] ?? "");
    if (head === "oo") {
      rest = rest.slice(1);
      if (rest.length === 0) return false;
      continue;
    }
    if (["command", "builtin", "exec"].includes(head)) {
      rest = rest.slice(1);
      if (rest[0] === "--") rest = rest.slice(1);
      if (rest.length === 0) return false;
      continue;
    }
    if (head === "timeout" || head === "gtimeout") {
      rest = rest.slice(1);
      if (rest.length < 2 || (rest[0] ?? "").startsWith("-")) return false;
      rest = rest.slice(1);
      continue;
    }
    break;
  }
  const head = base(rest[0] ?? "");
  const args = rest.slice(1);
  if (head === "git") return askGit(args);
  if (head === "vipune") return askVipune(args);
  if (head === "uniq") return askUniq(args);
  if (head === "find")
    return !args.some(
      (arg) =>
        FIND_WRITE_OPTIONS.has(arg) || arg.startsWith("-fprintf=") || arg.startsWith("-fprint="),
    );
  if (head === "file")
    return !args.some(
      (arg) => hasShortOption([arg], "C") || hasLongOptionPrefix([arg], ["--compile"]),
    );
  if (head === "sort")
    return (
      !hasLongOptionPrefix(args, ["--output", "--compress-program", "--temporary-directory"]) &&
      !hasShortOption(args, "oT") &&
      !args.some(
        (arg) =>
          arg === "--output" ||
          arg.startsWith("--output=") ||
          arg === "--compress-program" ||
          arg.startsWith("--compress-program=") ||
          arg === "--temporary-directory" ||
          arg.startsWith("--temporary-directory="),
      )
    );
  if (head === "tree")
    return (
      !hasLongOptionPrefix(args, ["--output"]) &&
      !hasShortOption(args, "o") &&
      !args.some((arg) => arg === "--output" || arg.startsWith("--output="))
    );
  if (head === "rg")
    return (
      !hasLongOptionPrefix(args, ["--pre", "--hostname-bin"]) &&
      !args.some(
        (arg) =>
          arg === "--pre" ||
          arg.startsWith("--pre=") ||
          arg === "--hostname-bin" ||
          arg.startsWith("--hostname-bin="),
      )
    );
  return SAFE_COMMANDS.has(head);
}

/** Shell glob expansion can turn one literal word into options or several paths. */
function hasUnquotedGlob(command: string): boolean {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/[*?[\]{}]/.test(ch)) return true;
  }
  return false;
}

/** Whether a shell command is restricted to read-only inspection operations. */
export function askBashReadOnly(command: string): boolean {
  if (
    command.trim() === "" ||
    /[<>`]/.test(command) ||
    command.includes("$") ||
    hasUnquotedGlob(command)
  )
    return false;
  const commands = simpleCommands(command);
  return commands.length > 0 && commands.every((words) => askWords(words));
}

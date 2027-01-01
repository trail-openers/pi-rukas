/** Read-only shell command policy for headless ask children. */

import { hasLongOptionPrefix, hasShortOption, optionName } from "./ask-command-options.ts";
import { askGitReadOnly } from "./ask-git-read-only.ts";
import { simpleCommands } from "./bash-destructive-write.ts";

const SAFE_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "wc",
  "cut",
  "paste",
  "column",
  "ls",
  "which",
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
  "grep",
]);
const FIND_WRITE_OPTIONS = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf",
]);
const UNIQ_VALUE_OPTIONS = new Set([
  "-f",
  "--skip-fields",
  "-s",
  "--skip-chars",
  "-w",
  "--check-chars",
]);
const UNIQ_READ_FLAGS = new Set([
  "-d",
  "-u",
  "-c",
  "-D",
  "-i",
  "-z",
  "--unique",
  "--repeated",
  "--count",
  "--ignore-case",
  "--zero-terminated",
]);

function askVipune(args: readonly string[]): boolean {
  if (
    args.some(
      (arg) =>
        arg === "--db-path" ||
        arg.startsWith("--db-path=") ||
        arg === "--repair" ||
        arg.startsWith("--repair=") ||
        arg === "--update" ||
        arg === "--delete" ||
        arg === "--prune" ||
        arg === "--add",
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
  )
    return true;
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
    if (arg.startsWith("-")) {
      if (!UNIQ_READ_FLAGS.has(name)) return false;
      continue;
    }
    operands += 1;
  }
  // GNU uniq takes an optional OUTPUT operand; only stdin/stdout is read-only.
  return operands <= 1;
}

function askWords(words: readonly string[]): boolean {
  let rest = [...words];
  if (rest.length === 0 || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0] ?? "")) return false;
  for (;;) {
    const head = rest[0] ?? "";
    // A path-qualified head can select an arbitrary executable. Only the
    // literal command names below are judged; arguments may still be paths.
    if (head.includes("/")) return false;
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
  const head = rest[0] ?? "";
  const args = rest.slice(1);
  if (head.includes("/")) return false;
  if (head === "git") return askGitReadOnly(args);
  if (head === "vipune") return askVipune(args);
  if (head === "uniq") return askUniq(args);
  if (head === "find")
    return !args.some(
      (arg) =>
        FIND_WRITE_OPTIONS.has(arg) ||
        arg.startsWith("-fprint") ||
        arg.startsWith("-fprintf") ||
        arg.startsWith("-fls"),
    );
  if (head === "file")
    return !args.some(
      (arg) => hasShortOption([arg], "C") || hasLongOptionPrefix([arg], ["--compile"]),
    );
  if (head === "sort")
    return (
      !hasLongOptionPrefix(args, ["--output", "--compress-program", "--temporary-directory"]) &&
      !hasShortOption(args, "oT")
    );
  if (head === "tree")
    return !hasLongOptionPrefix(args, ["--output"]) && !hasShortOption(args, "o");
  if (head === "rg" || head === "grep")
    return !hasLongOptionPrefix(args, ["--pre", "--hostname-bin"]);
  if (head === "printf") {
    // Assignment can change shell state such as PATH and select another executable.
    for (const arg of args) {
      if (arg === "--" || !arg.startsWith("-")) break;
      if (arg.startsWith("-v")) return false;
    }
  }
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

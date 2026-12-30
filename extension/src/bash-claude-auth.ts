/**
 * bash-claude-auth — the pure predicate for Claude Code authentication changes.
 *
 * A child must not run `claude auth login` or `claude auth logout`: either can
 * change the operator's own Claude Code session. The predicate reads command
 * structure, not prose, so a grep or a forge issue body that mentions those
 * words stays allowed. It has no Pi, environment or filesystem dependency.
 *
 * The wrapper and shell-body readers are shared with the other command guards:
 * `simpleCommands` and `unwrap` strip process wrappers and assignments, while
 * the local shell reader and `findExecBodies` follow shell and `find -exec` payloads.
 * The authentication verb is read strictly only at the command position. In
 * particular, `grep claude auth logout file` is arguments to grep, not an
 * invocation of Claude Code.
 */

import path from "node:path";
import { simpleCommands, unwrap } from "./bash-destructive-write.ts";
import { commandPrefixLength } from "./public-hygiene-prefix.ts";

/** Bound nested shell/exec bodies, as in the memory-write predicate. */
const MAX_DEPTH = 4;

/** Auth subcommands that are read-only or help rather than a session change. */
const SAFE_AUTH_WORDS = new Set(["status", "help", "--help", "-h"]);
const SAFE_CLAUDE_WORDS = new Set(["--version", "--help", "-h"]);

export type ClaudeAuthVerdict = { kind: "verb"; verb: "login" | "logout" } | { kind: "unresolved" };

/** Shell-quote one word when an exec payload has to be re-parsed as a command line. */
const quoteWord = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;

/** The verdict for an argv whose command word is `claude`. */
function authVerdict(argv: readonly string[]): ClaudeAuthVerdict | undefined {
  const command = argv[1];
  if (command === undefined || SAFE_CLAUDE_WORDS.has(command)) return undefined;
  if (command !== "auth") return { kind: "unresolved" };
  const verb = argv[2];
  if (verb === "login" || verb === "logout") return { kind: "verb", verb };
  // A missing verb and the read-only/help forms are not session changes. An
  // unreadable or unknown verb is refused rather than guessed at.
  if (verb === undefined || SAFE_AUTH_WORDS.has(verb)) return undefined;
  return { kind: "unresolved" };
}

const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const PARALLEL_VALUE_OPTIONS = new Set([
  "-n",
  "--max-args",
  "-j",
  "--jobs",
  "-P",
  "--max-procs",
  "-N",
  "--max-lines",
  "-d",
  "--delay",
  "-S",
  "--replace",
  "-a",
  "--arg-file",
  "-T",
  "--termseq",
  "--timeout",
  "-r",
  "--results",
]);

/** The actual `find` actions, skipping words inside an earlier action's body. */
function findExecBodies(argv: readonly string[]): string[][] {
  if (path.basename(argv[0] ?? "") !== "find") return [];
  const bodies: string[][] = [];
  for (let i = 1; i < argv.length; i++) {
    if (!FIND_EXEC.has(argv[i] ?? "")) continue;
    const start = i + 1;
    let end = start;
    while (end < argv.length && argv[end] !== ";" && argv[end] !== "+") end++;
    if (end > start) bodies.push(argv.slice(start, end));
    i = end;
  }
  return bodies;
}

/** The command template GNU parallel executes, not its input rows or options. */
function parallelVerdict(argv: readonly string[], depth: number): ClaudeAuthVerdict | undefined {
  const divider = argv.findIndex((word, i) => i > 0 && (word === ":::" || word === "::::"));
  const words = argv.slice(1, divider < 0 ? undefined : divider);
  let at = 0;
  while (at < words.length) {
    const word = words[at] ?? "";
    if (word === "--") {
      at++;
      break;
    }
    if (!word.startsWith("-")) break;
    at += PARALLEL_VALUE_OPTIONS.has(word) ? 2 : 1;
  }
  if (at >= words.length) return undefined;
  const template = words[at] ?? "";
  if (/\s/.test(template)) {
    return claudeAuthVerdictOf(
      [template, ...words.slice(at + 1).map(quoteWord)].join(" "),
      depth + 1,
    );
  }
  return argvVerdict(words.slice(at), depth + 1);
}

const RUNUSER_VALUE_OPTIONS = new Set([
  "-u",
  "--user",
  "-g",
  "--group",
  "-G",
  "--supplementary-group",
  "-s",
  "--shell",
  "-w",
  "--whitelist-environment",
]);
const COMMAND_BODY_OPTIONS = new Set(["--command", "--session-command"]);
const COMMAND_BODY_INLINE = /^(?:--command|--session-command)=(.*)$/;
const SHORT_COMMAND_OPTION = /^-[a-zA-Z]*c[a-zA-Z]*$/;

function isCommandBodyOption(word: string): boolean {
  return (
    COMMAND_BODY_OPTIONS.has(word) ||
    COMMAND_BODY_INLINE.test(word) ||
    SHORT_COMMAND_OPTION.test(word)
  );
}

/** Read a shell body from a short or long command option, including attached values. */
function commandBodyOption(word: string, next: string | undefined): string | undefined {
  if (COMMAND_BODY_OPTIONS.has(word)) return next;
  const inline = COMMAND_BODY_INLINE.exec(word);
  if (inline) return inline[1] ?? "";
  const c = word.indexOf("c");
  return word.slice(c + 1) || next;
}

/** `runuser` executes a direct operand after `--`, or a shell body after `-c`. */
function runuserVerdict(argv: readonly string[], depth: number): ClaudeAuthVerdict | undefined {
  let at = 1;
  let userOption = false;
  let userAllowed = true;
  while (at < argv.length) {
    const word = argv[at] ?? "";
    if (word === "--") return argvVerdict(argv.slice(at + 1), depth + 1);
    if (isCommandBodyOption(word)) {
      const body = commandBodyOption(word, argv[at + 1]);
      return body === undefined ? undefined : claudeAuthVerdictOf(body, depth + 1);
    }
    if (word.startsWith("-")) {
      if (word === "-u" || word === "--user" || word.startsWith("--user=") || /^-u.+/.test(word)) {
        userOption = true;
      }
      at += RUNUSER_VALUE_OPTIONS.has(word) ? 2 : 1;
      continue;
    }
    // Without -u, one bare word may be the user; a later word is the command.
    if (!userOption && userAllowed) {
      userAllowed = false;
      at++;
      continue;
    }
    return argvVerdict(argv.slice(at), depth + 1);
  }
  return undefined;
}

/** The command body when watch is in the leading wrapper chain. */
function watchBody(original: readonly string[], rest: readonly string[]): string[] | undefined {
  const watchAt = original.findIndex(
    (word, i) => i < original.length - 1 && path.basename(word) === "watch",
  );
  if (watchAt < 0 || original.length - rest.length <= watchAt) return undefined;
  let at = watchAt + 1;
  while (at < original.length) {
    const word = original[at] ?? "";
    if (word === "--") {
      at++;
      break;
    }
    if (!word.startsWith("-")) break;
    at += word === "-n" || word === "--interval" ? 2 : 1;
  }
  const body = original.slice(at);
  return body.length > 0 ? body : undefined;
}

/** Follow only the script operand a shell actually executes, not its positional parameters. */
function nestedVerdict(argv: readonly string[], depth: number): ClaudeAuthVerdict | undefined {
  const head = path.basename(argv[0] ?? "");
  if (head === "eval") return claudeAuthVerdictOf(argv.slice(1).join(" "), depth + 1);
  if (head === "parallel") return parallelVerdict(argv, depth);
  if (head === "runuser") return runuserVerdict(argv, depth);
  if (!SHELLS.has(head) && head !== "script" && head !== "su") return undefined;
  const flag = argv.findIndex((word, i) => i > 0 && isCommandBodyOption(word));
  const body = flag >= 0 ? commandBodyOption(argv[flag] ?? "", argv[flag + 1]) : undefined;
  return body === undefined ? undefined : claudeAuthVerdictOf(body, depth + 1);
}

/** The verdict for one already-split simple command, including nested bodies. */
function argvVerdict(argv: readonly string[], depth: number): ClaudeAuthVerdict | undefined {
  if (depth > MAX_DEPTH) {
    return argv.some((word) => word.includes("claude")) ? { kind: "unresolved" } : undefined;
  }
  const original = argv.slice(commandPrefixLength(argv));
  const { argv: unwrapped, split } = unwrap(original);
  if (split !== undefined) {
    const [payload = "", ...tail] = split;
    return claudeAuthVerdictOf([payload, ...tail.map(quoteWord)].join(" "), depth + 1);
  }
  const rest = unwrapped.slice(commandPrefixLength(unwrapped));
  const head = path.basename(rest[0] ?? "");
  if (head === "claude") return authVerdict(rest);
  if (head === "unbuffer") {
    let at = 1;
    while (at < rest.length && (rest[at] ?? "").startsWith("-")) at++;
    return argvVerdict(rest.slice(at), depth + 1);
  }
  if (head === "busybox") return argvVerdict(rest.slice(1), depth + 1);

  // Only watch re-parses a whitespace-bearing command string. A quoted word
  // on its own is an executable name, not a shell command line.
  const watch = watchBody(original, rest);
  if (watch !== undefined) {
    if (/\s/.test(watch[0] ?? "")) {
      return claudeAuthVerdictOf(
        [watch[0] ?? "", ...watch.slice(1).map(quoteWord)].join(" "),
        depth + 1,
      );
    }
    return argvVerdict(watch, depth + 1);
  }

  // Only a shell head turns its script operand into a new command line. Other
  // words are arguments, which is what keeps grep/gh/echo prose allowed.
  const nested = nestedVerdict(rest, depth);
  if (nested !== undefined) return nested;
  // Keep each exec body as argv: rejoining it would turn quoted prose into
  // additional shell words. The recursive call owns wrapper unwrapping.
  for (const body of findExecBodies(rest)) {
    const verdict = argvVerdict(body, depth + 1);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
}

const ASSIGNMENT_WORD = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const ASSIGNMENT_PREFIXES = new Set(["export", "local", "readonly", "declare", "typeset"]);
/** Expand only variables assigned earlier in this command line. */
function expandVariables(
  words: readonly string[],
  variables: ReadonlyMap<string, string>,
): string[] {
  return words.map((word) =>
    word.replace(
      /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g,
      (match: string, braced: string | undefined, plain: string | undefined) =>
        variables.get(braced ?? plain ?? "") ?? match,
    ),
  );
}

function rememberAssignments(words: readonly string[], variables: Map<string, string>): void {
  let at = ASSIGNMENT_PREFIXES.has(words[0] ?? "") ? 1 : 0;
  for (; at < words.length; at++) {
    const match = ASSIGNMENT_WORD.exec(words[at] ?? "");
    if (!match) break;
    variables.set(match[1] ?? "", match[2] ?? "");
  }
}

/** Split one command line; each simple command is unwrapped with the same depth bound. */
function commandVerdict(command: string, depth: number): ClaudeAuthVerdict | undefined {
  if (depth > MAX_DEPTH) return command.includes("claude") ? { kind: "unresolved" } : undefined;
  const variables = new Map<string, string>();
  for (const words of simpleCommands(command)) {
    const expanded = expandVariables(words, variables);
    rememberAssignments(expanded, variables);
    const verdict = argvVerdict(expanded, depth);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
}

/**
 * The first authentication change or unreadable auth verb in a bash command.
 * `undefined` means that no such invocation is present.
 */
export function claudeAuthVerdictOf(command: string, depth = 0): ClaudeAuthVerdict | undefined {
  return commandVerdict(command, depth);
}

/** Boolean form for callers that do not need the refusal label. */
export function isClaudeAuth(command: string): boolean {
  return claudeAuthVerdictOf(command) !== undefined;
}

/** Wrapper-specific command readers for the Claude Code auth predicate. */

import type { ClaudeAuthVerdict } from "./bash-claude-auth.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import {
  attachedPlaceholder,
  commandName,
  isReplaceOption,
  xargsPlaceholders,
} from "./write-fence-bash-split.ts";

export interface WrapperDeps {
  isDynamic(word: Word): boolean;
  unresolved(): ClaudeAuthVerdict;
  quoteWord(word: string): string;
  argvVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined;
  shellBodyVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined;
  claudeAuthVerdictOf(command: string, depth: number): ClaudeAuthVerdict | undefined;
}

export const PROSE_HEADS = new Set(["echo", "printf", "grep", "rg", "git", "gh", "cat"]);

// Global options before Claude's subcommand. Value options are consumed with
// their operand; boolean options (including optional-value flags) are not.
const CLAUDE_GLOBAL_VALUE_OPTIONS = new Set([
  "-n",
  "--name",
  "--agent",
  "--agents",
  "--add-dir",
  "--allowedTools",
  "--allowed-tools",
  "--append-system-prompt",
  "--autocompact",
  "--betas",
  "--debug-file",
  "--effort",
  "--environment",
  "--fallback-model",
  "--file",
  "--input-format",
  "--json-schema",
  "--max-budget-usd",
  "--mcp-config",
  "--model",
  "--output-format",
  "--permission-mode",
  "--permission-prompts",
  "--plugin-dir",
  "--plugin-url",
  "--prompt-suggestions",
  "--remote-control-session-name-prefix",
  "--resume",
  "-r",
  "--session-id",
  "--setting-sources",
  "--settings",
  "--system-prompt",
  "--system-prompt-snapshot",
  "--tools",
]);

const CLAUDE_GLOBAL_BOOLEAN_OPTIONS = new Set([
  "-c",
  "--continue",
  "-d",
  "--debug",
  "-h",
  "--help",
  "-p",
  "--print",
  "-v",
  "--version",
  "--verbose",
  "--ax-screen-reader",
  "--allow-account-switch",
  "--allow-dangerously-skip-permissions",
  "--bare",
  "--bg",
  "--background",
  "--brief",
  "--chrome",
  "--cloud",
  "--disable-slash-commands",
  "--dangerously-skip-permissions",
  "--desktop",
  "--exclude-dynamic-system-prompt-sections",
  "--fork-session",
  "--forward-subagent-text",
  "--from-pr",
  "--ide",
  "--include-hook-events",
  "--include-partial-messages",
  "--no-chrome",
  "--no-session-persistence",
  "--safe-mode",
  "--restricted",
  "--strict-mcp-config",
  "--tmux",
  "--worktree",
  "-w",
]);

/**
 * Locate the actual `auth` subcommand, not an `auth` consumed as a global
 * option value. `-1` means an option could not be classified and a later auth
 * word makes the invocation unreadable.
 */
export function authSubcommandIndex(args: readonly Word[]): number | undefined {
  let at = 0;
  while (at < args.length) {
    const word = args[at];
    if (word === undefined) break;
    if (word.text === "auth" && !word.dyn && word.glob !== true) return at;
    if (word.text === "--") {
      at++;
      break;
    }
    if (!word.text.startsWith("-") || word.text === "-") return undefined;
    if (word.dyn || word.glob === true) return -1;
    if (word.text.startsWith("--") && word.text.includes("=")) {
      at++;
      continue;
    }
    if (CLAUDE_GLOBAL_VALUE_OPTIONS.has(word.text)) {
      at += 2;
      continue;
    }
    if (word.text.length > 2 && CLAUDE_GLOBAL_VALUE_OPTIONS.has(word.text.slice(0, 2))) {
      at++;
      continue;
    }
    if (CLAUDE_GLOBAL_BOOLEAN_OPTIONS.has(word.text)) {
      at++;
      continue;
    }
    return args.slice(at + 1).some((item) => item.text === "auth" && !item.dyn) ? -1 : undefined;
  }
  return args[at]?.text === "auth" ? at : undefined;
}

/** The non-empty replacement strings xargs substitutes into a command word. */
export function xargsShellPlaceholders(command: readonly Word[]): string[] {
  if (commandName(command[0]?.text ?? "") !== "xargs") return [];
  const args = command.slice(1);
  if (!args.some((word) => isReplaceOption(word) || attachedPlaceholder(word) !== undefined)) {
    return [];
  }
  return xargsPlaceholders(args).filter((placeholder) => placeholder.length > 0);
}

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
  "--joblog",
  "--workdir",
  "--sshlogin",
  "--sshlogin-file",
  "--return",
  "--cleanup",
  "--link",
  "--copy",
  "--move",
  "--header",
  "--header-file",
  "--jobname",
  "--pipepart",
  "--round-robin",
]);
const PARALLEL_BOOLEAN_OPTIONS = new Set([
  "--will-cite",
  "--no-notice",
  "--no-run-if-empty",
  "--halt",
  "--halt-on-error",
  "--eta",
  "--progress",
  "--bar",
  "--quiet",
  "--verbose",
  "--debug",
  "--trace",
  "--shell",
  "--transfer",
  "--null",
  "--keep-order",
  "--seq",
  "--pipe",
]);
const USER_VALUE_OPTIONS = new Set([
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
const USER_BOOLEAN_OPTIONS = new Set([
  "-",
  "-p",
  "--pty",
  "-P",
  "--preserve-environment",
  "-l",
  "--login",
  "-m",
]);

/** Judge the command template GNU parallel executes, not its input rows. */
export function parallelVerdict(
  words: readonly Word[],
  depth: number,
  deps: WrapperDeps,
): ClaudeAuthVerdict | undefined {
  const { isDynamic, unresolved, quoteWord, argvVerdict, claudeAuthVerdictOf } = deps;
  const divider = words.findIndex(
    (word, i) => i > 0 && (word.text === ":::" || word.text === "::::"),
  );
  const args = words.slice(1, divider < 0 ? undefined : divider);
  let at = 0;
  while (at < args.length) {
    const word = args[at];
    if (word === undefined) break;
    if (word.text === "--") {
      at++;
      break;
    }
    if (!word.text.startsWith("-")) break;
    if (word.text.includes("=") && word.text.startsWith("--")) {
      at++;
      continue;
    }
    if (PARALLEL_VALUE_OPTIONS.has(word.text)) {
      at += 2;
      continue;
    }
    if (PARALLEL_BOOLEAN_OPTIONS.has(word.text)) {
      at++;
      continue;
    }
    // An unknown option cannot be proven to be boolean or value-taking.
    return words.some((item) => isDynamic(item) || item.text.includes("claude"))
      ? unresolved()
      : undefined;
  }
  if (at >= args.length) return undefined;
  const template = args[at];
  if (template === undefined || isDynamic(template)) return unresolved();
  if (/\s/.test(template.text)) {
    return claudeAuthVerdictOf(
      [template.text, ...args.slice(at + 1).map((word) => quoteWord(word.text))].join(" "),
      depth + 1,
    );
  }
  return argvVerdict(args.slice(at), depth + 1);
}

/** Judge a direct operand or shell body used by `su`/`runuser`. */
export function userShellVerdict(
  words: readonly Word[],
  depth: number,
  deps: WrapperDeps,
): ClaudeAuthVerdict | undefined {
  const { isDynamic, unresolved, argvVerdict, shellBodyVerdict } = deps;
  let userSupplied = false;
  for (let at = 1; at < words.length; at++) {
    const word = words[at];
    if (word === undefined) break;
    if (word.text === "--") return argvVerdict(words.slice(at + 1), depth + 1);
    if (isDynamic(word)) return unresolved();
    if (!word.text.startsWith("-") && userSupplied) {
      return argvVerdict(words.slice(at), depth + 1);
    }
    const body = shellBodyVerdict(
      [words[0] ?? { text: "", dyn: false }, ...words.slice(at)],
      depth,
    );
    if (body !== undefined) return body;
    if (word.text.startsWith("-")) {
      const userOption =
        word.text === "-u" ||
        word.text === "--user" ||
        word.text.startsWith("--user=") ||
        /^-u.+/.test(word.text);
      if (userOption) userSupplied = true;
      const takesValue = USER_VALUE_OPTIONS.has(word.text);
      const attached = word.text.includes("=") || /^-.[^-]/.test(word.text);
      if (!takesValue && !attached && !USER_BOOLEAN_OPTIONS.has(word.text)) {
        return words.some((item) => isDynamic(item) || item.text.includes("claude"))
          ? unresolved()
          : undefined;
      }
      if (takesValue) at++;
      continue;
    }
    // The first bare word is the user unless -u already supplied it.
    userSupplied = true;
  }
  return undefined;
}

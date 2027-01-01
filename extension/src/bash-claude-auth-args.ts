/** Auth argument parsing for the Claude Code session guard. */

import type { Word } from "./write-fence-bash-lex.ts";
import { commandName } from "./write-fence-bash-split.ts";

const READ_ONLY_VERBS = new Set(["status", "help"]);

// Global options whose values are required and occupy one word. Variadic and
// optional-value options are listed separately because their boundaries decide
// whether a later `auth` word is the command or another option value.
const CLAUDE_VALUE_OPTIONS = new Set([
  "-n",
  "--name",
  "--agent",
  "--agents",
  "--append-system-prompt",
  "--autocompact",
  "--debug-file",
  "--effort",
  "--environment",
  "--fallback-model",
  "--input-format",
  "--json-schema",
  "--max-budget-usd",
  "--model",
  "--output-format",
  "--permission-mode",
  "--permission-prompts",
  "--plugin-dir",
  "--plugin-url",
  "--remote-control-session-name-prefix",
  "--session-id",
  "--setting-sources",
  "--settings",
  "--system-prompt",
  "--system-prompt-snapshot",
]);

const CLAUDE_VARIADIC_OPTIONS = new Set([
  "--add-dir",
  "--allowedTools",
  "--allowed-tools",
  "--betas",
  "--disallowedTools",
  "--disallowed-tools",
  "--file",
  "--mcp-config",
  "--tools",
]);

const CLAUDE_OPTIONAL_VALUE_OPTIONS = new Set([
  "-d",
  "--debug",
  "--cloud",
  "--from-pr",
  "-r",
  "--resume",
  "--prompt-suggestions",
  "--remote-control",
  "--teleport",
  "--tmux",
  "-w",
  "--worktree",
]);

const CLAUDE_BOOLEAN_OPTIONS = new Set([
  "-c",
  "--continue",
  "-h",
  "--help",
  "-p",
  "--print",
  "-v",
  "--version",
  "--allow-account-switch",
  "--allow-dangerously-skip-permissions",
  "--ax-screen-reader",
  "--bg",
  "--background",
  "--bare",
  "--brief",
  "--chrome",
  "--dangerously-skip-permissions",
  "--desktop",
  "--disable-slash-commands",
  "--exclude-dynamic-system-prompt-sections",
  "--fork-session",
  "--forward-subagent-text",
  "--ide",
  "--include-hook-events",
  "--include-partial-messages",
  "--no-chrome",
  "--no-session-persistence",
  "--replay-user-messages",
  "--restricted",
  "--safe-mode",
  "--strict-mcp-config",
  "--verbose",
]);

const CLAUDE_SHORT_BOOLEAN = new Set(["c", "h", "p", "v"]);

type OptionShape = "attached" | "boolean" | "required" | "optional" | "variadic" | "unknown";

function longOptionShape(name: string): OptionShape {
  if (CLAUDE_VARIADIC_OPTIONS.has(name)) return "variadic";
  if (CLAUDE_VALUE_OPTIONS.has(name)) return "required";
  if (CLAUDE_OPTIONAL_VALUE_OPTIONS.has(name)) return "optional";
  if (CLAUDE_BOOLEAN_OPTIONS.has(name)) return "boolean";
  return "unknown";
}

function shortOptionShape(word: string): OptionShape {
  if (word.length === 2) {
    if (CLAUDE_VALUE_OPTIONS.has(word)) return "required";
    if (CLAUDE_OPTIONAL_VALUE_OPTIONS.has(word)) return "optional";
    if (CLAUDE_BOOLEAN_OPTIONS.has(word)) return "boolean";
  }
  if (word.length > 2 && !word.startsWith("--")) {
    const option = word.slice(0, 2);
    if (CLAUDE_VALUE_OPTIONS.has(option) || CLAUDE_OPTIONAL_VALUE_OPTIONS.has(option)) {
      return "attached";
    }
    if ([...word.slice(1)].every((char) => CLAUDE_SHORT_BOOLEAN.has(char))) return "boolean";
  }
  return "unknown";
}

export type ClaudeAuthVerdict = { kind: "verb"; verb: "login" | "logout" } | { kind: "unresolved" };

export const unresolved = (): ClaudeAuthVerdict => ({ kind: "unresolved" });
export const isDynamic = (word: Word): boolean =>
  word.dyn || word.glob === true || /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(word.text);

const optionLike = (text: string): boolean => text.startsWith("-") && text !== "-";

/** The verdict for the auth arguments of a literal `claude` invocation. */
export function authVerdict(args: readonly Word[]): ClaudeAuthVerdict | undefined {
  let at = 0;
  while (at < args.length) {
    const word = args[at];
    if (word === undefined) break;
    if (word.text === "auth" && !isDynamic(word)) break;
    if (isDynamic(word)) return unresolved();
    if (word.text === "--") {
      at++;
      break;
    }
    if (!optionLike(word.text)) return undefined;

    if (word.text.startsWith("--")) {
      const equals = word.text.indexOf("=");
      const name = equals < 0 ? word.text : word.text.slice(0, equals);
      const shape = longOptionShape(name);
      if (equals >= 0) {
        if (shape === "variadic") {
          let next = at + 1;
          while (next < args.length) {
            const value = args[next];
            if (value === undefined) break;
            if (value.text === "--" || optionLike(value.text)) break;
            if (isDynamic(value)) return unresolved();
            next++;
          }
          at = next;
          continue;
        }
        if (shape === "required" || shape === "optional") {
          at++;
          continue;
        }
        return unresolved();
      }
      if (shape === "variadic") {
        let next = at + 1;
        let values = 0;
        while (next < args.length) {
          const value = args[next];
          if (value === undefined) break;
          if (value.text === "--" || optionLike(value.text)) break;
          if (isDynamic(value)) return unresolved();
          values++;
          next++;
        }
        if (values === 0) return unresolved();
        at = next;
        continue;
      }
      if (shape === "required") {
        const value = args[at + 1];
        if (value === undefined || value.text === "--" || isDynamic(value)) return unresolved();
        at += 2;
        continue;
      }
      if (shape === "optional") {
        const value = args[at + 1];
        if (value === undefined || value.text === "--" || optionLike(value.text)) {
          at++;
          continue;
        }
        if (isDynamic(value)) return unresolved();
        if (value.text === "auth") {
          at++;
          continue;
        }
        at += 2;
        continue;
      }
      if (shape === "boolean") {
        at++;
        continue;
      }
      return unresolved();
    }

    const shape = shortOptionShape(word.text);
    if (shape === "attached" || shape === "boolean") {
      at++;
      continue;
    }
    if (shape === "required") {
      const value = args[at + 1];
      if (value === undefined || value.text === "--" || isDynamic(value)) return unresolved();
      at += 2;
      continue;
    }
    if (shape === "optional") {
      const value = args[at + 1];
      if (value === undefined || value.text === "--" || optionLike(value.text)) {
        at++;
        continue;
      }
      if (isDynamic(value)) return unresolved();
      if (value.text === "auth") {
        at++;
        continue;
      }
      at += 2;
      continue;
    }
    return unresolved();
  }

  const auth = args[at];
  if (auth?.text !== "auth" || (auth !== undefined && isDynamic(auth))) return undefined;
  at++;
  if (args[at]?.text === "--") at++;
  const verb = args[at];
  if (verb === undefined) return undefined;
  if (isDynamic(verb)) return unresolved();
  if (verb.text === "login" || verb.text === "logout") return { kind: "verb", verb: verb.text };
  if (READ_ONLY_VERBS.has(verb.text) || verb.text === "--help" || verb.text === "-h") {
    return undefined;
  }
  if (verb.text.startsWith("-")) return unresolved();
  return unresolved();
}

/** Judge one already wrapper-stripped argv. */
export function invocationVerdict(words: readonly Word[]): ClaudeAuthVerdict | undefined {
  const command = words[0];
  if (command === undefined) return undefined;
  if (isDynamic(command)) return unresolved();
  if (commandName(command.text) !== "claude") return undefined;
  return authVerdict(words.slice(1));
}

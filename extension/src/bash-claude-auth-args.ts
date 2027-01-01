/** Auth argument parsing for the Claude Code session guard. */

import type { Word } from "./write-fence-bash-lex.ts";
import { commandName } from "./write-fence-bash-split.ts";

const READ_ONLY_VERBS = new Set(["status", "help"]);

// Claude global options which consume the following word. Other leading
// options are boolean for this purpose; a later literal `auth` is still judged
// at its actual position rather than mistaken for an option value.
const CLAUDE_VALUE_OPTIONS = new Set([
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

export type ClaudeAuthVerdict = { kind: "verb"; verb: "login" | "logout" } | { kind: "unresolved" };

export const unresolved = (): ClaudeAuthVerdict => ({ kind: "unresolved" });
export const isDynamic = (word: Word): boolean =>
  word.dyn || word.glob === true || /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(word.text);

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
    if (!word.text.startsWith("-") || word.text === "-") return undefined;
    if (word.text.startsWith("--") && word.text.includes("=")) {
      at++;
      continue;
    }
    const attachedShort =
      word.text.length > 2 &&
      !word.text.startsWith("--") &&
      CLAUDE_VALUE_OPTIONS.has(word.text.slice(0, 2));
    if (attachedShort) {
      at++;
      continue;
    }
    if (CLAUDE_VALUE_OPTIONS.has(word.text)) {
      const value = args[at + 1];
      if (value === undefined || isDynamic(value)) return unresolved();
      at += 2;
      continue;
    }
    at++;
  }
  const auth = args[at];
  if (auth?.text !== "auth" || (auth !== undefined && isDynamic(auth))) return undefined;
  at++;
  if (args[at]?.text === "--") at++;
  const verb = args[at];
  if (verb === undefined) return undefined;
  if (isDynamic(verb)) return unresolved();
  if (verb.text === "login" || verb.text === "logout") return { kind: "verb", verb: verb.text };
  if (READ_ONLY_VERBS.has(verb.text) || verb.text.startsWith("-")) return undefined;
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

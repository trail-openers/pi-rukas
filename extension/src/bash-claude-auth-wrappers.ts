/** Wrapper-specific command readers for the Claude Code auth predicate. */

import type { ClaudeAuthVerdict } from "./bash-claude-auth.ts";
import type { Word } from "./write-fence-bash-lex.ts";

export interface WrapperDeps {
  isDynamic(word: Word): boolean;
  unresolved(): ClaudeAuthVerdict;
  quoteWord(word: string): string;
  argvVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined;
  shellBodyVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined;
  claudeAuthVerdictOf(command: string, depth: number): ClaudeAuthVerdict | undefined;
}

export const PROSE_HEADS = new Set(["echo", "printf", "grep", "rg", "git", "gh", "cat"]);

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

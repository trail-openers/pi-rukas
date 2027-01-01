/**
 * bash-claude-auth — the Pi-free predicate for Claude Code session changes.
 *
 * Only command position is interpreted as an invocation. Quoted prose, search
 * terms, forge bodies and here-document data stay allowed; command substitutions
 * are judged separately because the shell really runs them. The lexer and
 * wrapper splitter are shared with the write fence.
 */

import {
  PROSE_HEADS,
  type WrapperDeps,
  parallelVerdict,
  userShellVerdict,
} from "./bash-claude-auth-wrappers.ts";
import { unwrap } from "./bash-destructive-write.ts";
import { type Tok, type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, isWrapper, stripPrefix } from "./write-fence-bash-split.ts";
import type { ProcessSubstitution } from "./write-fence-bash-words.ts";

const MAX_DEPTH = 4;
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const READ_ONLY_VERBS = new Set(["status", "help"]);
export type ClaudeAuthVerdict = { kind: "verb"; verb: "login" | "logout" } | { kind: "unresolved" };

const quoteWord = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`;
const isDynamic = (word: Word): boolean => word.dyn || word.glob === true;
const isBraceDynamic = (word: Word): boolean => /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(word.text);
const unresolved = (): ClaudeAuthVerdict => ({ kind: "unresolved" });
const wrapperDeps: WrapperDeps = {
  isDynamic,
  unresolved,
  quoteWord,
  argvVerdict,
  shellBodyVerdict,
  claudeAuthVerdictOf,
};

interface SimpleCommand {
  words: Word[];
  heredocs: string[];
  hereStrings: Word[];
  processSubs: ProcessSubstitution[];
  inputRedirect: boolean;
  piped: boolean;
}

const emptyCommand = (): SimpleCommand => ({
  words: [],
  heredocs: [],
  hereStrings: [],
  processSubs: [],
  inputRedirect: false,
  piped: false,
});

/** Split lexer tokens into simple commands while retaining stdin edges. */
function commandWords(tokens: readonly Tok[], bodies: readonly string[]): SimpleCommand[] {
  const commands: SimpleCommand[] = [];
  let current = emptyCommand();
  let pipeBefore = false;
  let bodyIndex = 0;
  const flush = (): void => {
    current.piped = pipeBefore;
    commands.push(current);
    current = emptyCommand();
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (token.kind === "word") {
      if (token.word.processSubs !== undefined) {
        current.processSubs.push(...token.word.processSubs);
      }
      current.words.push(token.word);
      continue;
    }
    if (token.text === "<<") {
      const delimiter = tokens[i + 1];
      if (delimiter?.kind === "word") i++;
      current.heredocs.push(bodies[bodyIndex++] ?? "");
      continue;
    }
    if (token.text === "<<<") {
      const operand = tokens[i + 1];
      if (operand?.kind === "word") {
        current.hereStrings.push(operand.word);
        i++;
      }
      continue;
    }
    const nextToken = tokens[i + 1];
    if (token.text === "<" && nextToken?.kind === "op" && nextToken.text === "&") {
      // `<&N` duplicates a descriptor instead of opening a file. A closed
      // descriptor supplies no program; any other source remains unreadable.
      const fd = tokens[i + 2];
      if (fd?.kind === "word" && !isDynamic(fd.word) && fd.word.text === "-") {
        i += 2;
        continue;
      }
      current.inputRedirect = true;
      if (fd?.kind === "word") i += 2;
      else i++;
      continue;
    }
    if (token.text === ">" || token.text === "<" || token.text === "dup") {
      if (token.text === "<") current.inputRedirect = true;
      const next = tokens[i + 1];
      if (next?.kind === "word") i++;
      continue;
    }
    if (token.text === "|" || token.text === "|&") {
      flush();
      pipeBefore = true;
      continue;
    }
    flush();
    pipeBefore = false;
  }
  flush();
  return commands;
}

/** The verdict for the auth arguments of a possible literal `claude` invocation. */
function authVerdict(args: readonly Word[]): ClaudeAuthVerdict | undefined {
  const literal = (word: Word | undefined): word is Word =>
    word !== undefined && !isDynamic(word) && !isBraceDynamic(word);
  const authAt = args.findIndex((word) => literal(word) && word.text === "auth");
  const hasDynamic = args.some((word) => isDynamic(word) || isBraceDynamic(word));
  if (authAt >= 0) {
    const separator = args[authAt + 1];
    const verbIndex =
      authAt +
      1 +
      (separator !== undefined && literal(separator) && separator.text === "--" ? 1 : 0);
    const verb = args[verbIndex];
    if (verb === undefined) return undefined;
    if (!literal(verb)) return unresolved();
    if (verb.text === "login" || verb.text === "logout") return { kind: "verb", verb: verb.text };
    if (READ_ONLY_VERBS.has(verb.text) || verb.text.startsWith("-")) return undefined;
    return unresolved();
  }
  if (!hasDynamic) return undefined;
  return unresolved();
}

/** Judge one already wrapper-stripped argv. */
function invocationVerdict(words: readonly Word[]): ClaudeAuthVerdict | undefined {
  const command = words[0];
  if (command === undefined) return undefined;
  if (isDynamic(command) || isBraceDynamic(command)) return unresolved();
  if (commandName(command.text) !== "claude") return undefined;
  return authVerdict(words.slice(1));
}

/** The body of a `find -exec` action, up to its `;` or `+` terminator. */
function execBody(words: readonly Word[], start: number): Word[] {
  const end = words.findIndex((word, i) => i >= start && (word.text === ";" || word.text === "+"));
  return words.slice(start, end < 0 ? undefined : end);
}

/** The option that supplies a shell/script program body, if present. */
function shellCommandOption(words: readonly Word[]): number {
  for (let i = 1; i < words.length; i++) {
    const word = words[i]?.text ?? "";
    if (word === "--") return -1;
    if (
      /^-([a-zA-Z]*?)c/.test(word) ||
      word === "--command" ||
      word.startsWith("--command=") ||
      word === "--session-command" ||
      word.startsWith("--session-command=")
    ) {
      return i;
    }
  }
  return -1;
}

/** Judge a shell/script command body, including attached option arguments. */
function shellBodyVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const option = shellCommandOption(words);
  if (option < 0) return undefined;
  const optionWord = words[option];
  if (optionWord === undefined) return undefined;
  const long =
    optionWord.text === "--command" ||
    optionWord.text.startsWith("--command=") ||
    optionWord.text === "--session-command" ||
    optionWord.text.startsWith("--session-command=");
  const attached = long
    ? optionWord.text.startsWith("--command=")
      ? optionWord.text.slice("--command=".length)
      : optionWord.text.startsWith("--session-command=")
        ? optionWord.text.slice("--session-command=".length)
        : ""
    : (/^-([a-zA-Z]*?)c(.*)$/.exec(optionWord.text)?.[2] ?? "");
  if (attached !== "") {
    if (isDynamic(optionWord)) return unresolved();
    if (/^[a-zA-Z]+$/.test(attached) && words[option + 1] !== undefined) return unresolved();
    return claudeAuthVerdictOf(attached, depth + 1);
  }
  if (isDynamic(optionWord)) return unresolved();
  const bodyIndex = words[option + 1]?.text === "--" ? option + 2 : option + 1;
  const body = words[bodyIndex];
  if (body === undefined) return undefined;
  if (isDynamic(body)) return unresolved();
  return claudeAuthVerdictOf(body.text, depth + 1);
}

/** Judge shell, eval, find and function bodies before judging the outer argv. */
function nestedVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const head = commandName(words[0]?.text ?? "");
  if (depth >= MAX_DEPTH) {
    if (
      (SHELLS.has(head) ||
        head === "eval" ||
        head === "script" ||
        head === "find" ||
        head === "function") &&
      words.some((word) => word.text.includes("claude") || isDynamic(word))
    ) {
      return unresolved();
    }
    return undefined;
  }
  if (head === "function") {
    const open = words.findIndex((word, i) => i > 1 && word.text === "{" && !isDynamic(word));
    if (open >= 0) return argvVerdict(words.slice(open + 1), depth + 1);
  }
  if (head === "coproc") return coprocVerdict(words, depth);
  if (head === "parallel") return parallelVerdict(words, depth, wrapperDeps);
  if (head === "su" || head === "runuser") return userShellVerdict(words, depth, wrapperDeps);
  if (head === "eval") {
    const args = words.slice(1);
    if (args[0]?.text === "--") args.shift();
    if (args.some(isDynamic)) return unresolved();
    return claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (SHELLS.has(head) || head === "script") return shellBodyVerdict(words, depth);
  if (head === "find") {
    for (let i = 0; i < words.length; i++) {
      if (!FIND_EXEC.has(words[i]?.text ?? "")) continue;
      const body = execBody(words, i + 1);
      const verdict = argvVerdict(body, depth + 1);
      if (verdict !== undefined) return verdict;
      // The recursive call judges nested -exec actions at their own command
      // position. Do not scan those same words again as outer actions.
      i += body.length;
    }
  }
  return undefined;
}

/** Judge a coprocess command, trying both the direct and optional-NAME forms. */
function coprocVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const rest = words.slice(1);
  if (rest.length === 0) return undefined;
  const direct = argvVerdict(rest, depth + 1, false);
  if (direct !== undefined) return direct;
  // A coproc NAME command is also valid bash. A single word containing spaces
  // is a command name, not a shell program, so it is deliberately not reparsed.
  return argvVerdict(rest.slice(1), depth + 1, false);
}

interface EnvSplit {
  payload: string[];
  dynamic: boolean;
}

/** Find an `env -S` payload behind wrappers that really precede it. */
function envSplit(words: readonly Word[]): EnvSplit | undefined {
  if (!words.some((word) => /^(?:-S|--split-string)/.test(word.text))) return undefined;
  for (let i = words.length - 1; i >= 0; i--) {
    if (commandName(words[i]?.text ?? "") !== "env") continue;
    if (stripPrefix(words.slice(0, i)).words.length !== 0) continue;
    const { split } = unwrap(words.slice(i).map((word) => word.text));
    if (split !== undefined) return { payload: split, dynamic: words.some(isDynamic) };
  }
  return undefined;
}

/** Judge one simple command, including nested bodies and wrapper payloads. */
function argvVerdict(
  words: readonly Word[],
  depth: number,
  reparseSingleWord = true,
): ClaudeAuthVerdict | undefined {
  if (words.length === 0) return undefined;
  if (depth > MAX_DEPTH) {
    return words.some((word) => isDynamic(word) || word.text.includes("claude"))
      ? unresolved()
      : undefined;
  }
  const split = envSplit(words);
  if (split !== undefined) {
    if (split.dynamic) return unresolved();
    const [payload = "", ...tail] = split.payload;
    return claudeAuthVerdictOf([payload, ...tail.map(quoteWord)].join(" "), depth + 1);
  }
  if (commandName(words[0]?.text ?? "") === "xargs") {
    // `-i` has an optional replacement value. Try both readings; a plain
    // replacement must not hide the command that follows it.
    for (let i = 1; i < words.length; i++) {
      if (words[i]?.text !== "-i" && words[i]?.text !== "-I") continue;
      for (const start of [i + 1, i + 2]) {
        const verdict = argvVerdict(words.slice(start), depth + 1);
        if (verdict !== undefined) return verdict;
      }
    }
  }
  const stripped = stripPrefix([...words]).words;
  if (stripped.length === 0) {
    // Optional wrapper values can consume the would-be command. Do not turn
    // that ambiguity into a pass when the raw words name an auth invocation.
    const raw = words.map((word) => word.text).join(" ");
    return words.some(isDynamic) || raw.includes("claude auth") ? unresolved() : undefined;
  }
  const single = stripped[0];
  if (stripped.length === 1 && single !== undefined && /\s/.test(single.text)) {
    if (isDynamic(single)) return unresolved();
    if (words.length === 1 && !reparseSingleWord) return undefined;
    return claudeAuthVerdictOf(single.text, depth + 1);
  }
  const nested = nestedVerdict(stripped, depth);
  if (nested !== undefined) return nested;
  const verdict = invocationVerdict(stripped);
  if (verdict !== undefined) return verdict;
  const raw = words.map((word) => word.text).join(" ");
  const head = commandName(stripped[0]?.text ?? "");
  if (
    isWrapper(commandName(words[0]?.text ?? "")) &&
    raw.includes("claude auth") &&
    !PROSE_HEADS.has(head)
  ) {
    return unresolved();
  }
  return undefined;
}

/** Judge the literal output a pipeline producer can give a shell consumer. */
function pipelineVerdict(producer: SimpleCommand, depth: number): ClaudeAuthVerdict | undefined {
  const words = stripPrefix([...producer.words]).words;
  const head = commandName(words[0]?.text ?? "");
  const args = words.slice(1).filter((word) => word.text !== "--" && !word.text.startsWith("-"));
  if (head === "echo") {
    if (args.some(isDynamic)) return unresolved();
    return claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (head === "printf") {
    if (args.some(isDynamic)) return unresolved();
    for (const arg of args) {
      const verdict = claudeAuthVerdictOf(arg.text, depth + 1);
      if (verdict !== undefined) return verdict;
    }
    return claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (head === "cat") {
    if (args.length > 0) return unresolved();
    const bodies = [...producer.heredocs, ...producer.hereStrings.map((word) => word.text)];
    if (bodies.length === 0) return unresolved();
    for (const body of bodies) {
      const verdict = claudeAuthVerdictOf(body, depth + 1);
      if (verdict !== undefined) return verdict;
    }
    return undefined;
  }
  return unresolved();
}

/** Whether wrapper stripping leaves a shell interpreter as the command. */
function isShellConsumer(words: readonly Word[]): boolean {
  const split = envSplit(words);
  let argv: Word[];
  if (split !== undefined) {
    const [payload = "", ...tail] = split.payload;
    const parsed = lex([payload, ...tail.map(quoteWord)].join(" "));
    if (parsed === undefined) return true;
    argv = commandWords(parsed.toks, parsed.bodies)[0]?.words ?? [];
  } else {
    argv = [...words];
  }
  const head = stripPrefix(argv).words[0];
  if (head === undefined || isDynamic(head)) return false;
  const name = commandName(head.text);
  return SHELLS.has(name) || name === "source" || name === ".";
}

/** Judge stdin programs only when the command is a shell interpreter or source builtin. */
function shellInputVerdict(
  command: SimpleCommand,
  producer: SimpleCommand | undefined,
  depth: number,
): ClaudeAuthVerdict | undefined {
  if (!isShellConsumer(command.words)) return undefined;
  if (shellCommandOption(stripPrefix([...command.words]).words) >= 0) return undefined;
  for (const body of command.heredocs) {
    const verdict = claudeAuthVerdictOf(body, depth + 1);
    if (verdict !== undefined) return verdict;
  }
  for (const operand of command.hereStrings) {
    if (isDynamic(operand)) return unresolved();
    const verdict = claudeAuthVerdictOf(operand.text, depth + 1);
    if (verdict !== undefined) return verdict;
  }
  for (const process of command.processSubs) {
    if (process.direction !== "<") continue;
    const parsed = lex(process.body);
    if (parsed === undefined) return unresolved();
    for (const producer of commandWords(parsed.toks, parsed.bodies)) {
      if (producer.words.length === 0) continue;
      const verdict = pipelineVerdict(producer, depth + 1);
      if (verdict !== undefined) return verdict;
    }
  }
  if (command.inputRedirect) return unresolved();
  if (command.piped)
    return producer === undefined ? unresolved() : pipelineVerdict(producer, depth);
  return undefined;
}

/** Return the first refused or unreadable auth invocation in a bash command. */
export function claudeAuthVerdictOf(command: string, depth = 0): ClaudeAuthVerdict | undefined {
  if (depth > MAX_DEPTH) return command.includes("claude") ? unresolved() : undefined;
  const parsed = lex(command);
  if (parsed === undefined) return command.includes("claude") ? unresolved() : undefined;
  for (const body of parsed.subs) {
    const verdict = claudeAuthVerdictOf(body, depth + 1);
    if (verdict !== undefined) return verdict;
  }
  const commands = commandWords(parsed.toks, parsed.bodies);
  let previous: SimpleCommand | undefined;
  for (const command of commands) {
    const verdict = argvVerdict(command.words, depth);
    if (verdict !== undefined) return verdict;
    const input = shellInputVerdict(command, command.piped ? previous : undefined, depth);
    if (input !== undefined) return input;
    previous = command;
  }
  return undefined;
}

/** Boolean forms for callers that do not need the verb label. */
export function isClaudeAuthChange(command: string, depth = 0): boolean {
  return claudeAuthVerdictOf(command, depth) !== undefined;
}

export const isClaudeAuthCommand = isClaudeAuthChange;
export const isClaudeAuth = isClaudeAuthChange;

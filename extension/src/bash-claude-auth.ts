/**
 * bash-claude-auth — the Pi-free predicate for Claude Code session changes.
 *
 * Only a command position is interpreted as an invocation. Quoted prose,
 * search terms, forge bodies and here-document data stay allowed; command
 * substitutions are judged separately because the shell really runs them.
 * The lexer and wrapper splitter are shared with the write fence.
 */

import {
  type ClaudeAuthVerdict,
  invocationVerdict,
  isDynamic,
  unresolved,
} from "./bash-claude-auth-args.ts";
import {
  type InputDeps,
  pipelineVerdict,
  xargsShellInputVerdict,
} from "./bash-claude-auth-input.ts";

export type { ClaudeAuthVerdict } from "./bash-claude-auth-args.ts";
import { unwrap } from "./bash-destructive-write.ts";
import { type Tok, type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, isWrapper, stripPrefix } from "./write-fence-bash-split.ts";

const MAX_DEPTH = 4;
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const EXTRA_WRAPPERS = new Set(["time", "parallel", "su", "runuser", "coproc"]);

const quoteWord = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`;

const inputDeps: InputDeps = { isDynamic, unresolved, judge: claudeAuthVerdictOf };

interface SimpleCommand {
  words: Word[];
  heredocs: string[];
  hereStrings: Word[];
  inputRedirect: boolean;
  piped: boolean;
}

const emptyCommand = (): SimpleCommand => ({
  words: [],
  heredocs: [],
  hereStrings: [],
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
    const next = tokens[i + 1];
    if (token.text === "<" && next?.kind === "op" && next.text === "&") {
      const fd = tokens[i + 2];
      if (fd?.kind === "word" && !isDynamic(fd.word) && fd.word.text === "-") {
        i += 2;
        continue;
      }
      // A descriptor zero on a pipeline is the pipeline's input, not a file.
      if (fd?.kind === "word" && fd.word.text === "0" && current.piped) {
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
      const target = tokens[i + 1];
      if (target?.kind === "word") i++;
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
  const attached = optionWord.text.startsWith("--command=")
    ? optionWord.text.slice("--command=".length)
    : optionWord.text.startsWith("--session-command=")
      ? optionWord.text.slice("--session-command=".length)
      : (/^-([a-zA-Z]*?)c(.*)$/.exec(optionWord.text)?.[2] ?? "");
  if (attached !== "") {
    if (isDynamic(optionWord)) return unresolved();
    return claudeAuthVerdictOf(attached, depth + 1);
  }
  if (isDynamic(optionWord)) return unresolved();
  const bodyIndex = words[option + 1]?.text === "--" ? option + 2 : option + 1;
  const body = words[bodyIndex];
  if (body === undefined) return undefined;
  if (isDynamic(body)) return unresolved();
  return claudeAuthVerdictOf(body.text, depth + 1);
}

/** Judge a coprocess command, trying both the direct and optional-NAME forms. */
function coprocVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const rest = words.slice(1);
  if (rest.length === 0) return undefined;
  return argvVerdict(rest, depth + 1) ?? argvVerdict(rest.slice(1), depth + 1);
}

/** Judge shell, eval, coprocess and find bodies before judging the outer argv. */
function nestedVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const head = commandName(words[0]?.text ?? "");
  if (depth >= MAX_DEPTH) {
    if (
      (SHELLS.has(head) ||
        head === "eval" ||
        head === "script" ||
        head === "find" ||
        head === "coproc" ||
        head === "parallel" ||
        head === "su" ||
        head === "runuser") &&
      words.some((word) => word.text.includes("claude") || isDynamic(word))
    ) {
      return unresolved();
    }
    return undefined;
  }
  if (head === "coproc") return coprocVerdict(words, depth);
  if (head === "parallel") {
    const rest = words.slice(1);
    if (rest.length === 1 && rest[0] !== undefined && /\s/.test(rest[0].text)) {
      return claudeAuthVerdictOf(rest[0].text, depth + 1);
    }
    return undefined;
  }
  if (head === "eval") {
    const args = words.slice(1);
    if (args[0]?.text === "--") args.shift();
    if (args.some(isDynamic)) return unresolved();
    return claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (SHELLS.has(head) || head === "script" || head === "su" || head === "runuser") {
    return shellBodyVerdict(words, depth);
  }
  if (head === "find") {
    for (let i = 0; i < words.length; i++) {
      if (!FIND_EXEC.has(words[i]?.text ?? "")) continue;
      const body = execBody(words, i + 1);
      const verdict = argvVerdict(body, depth + 1);
      if (verdict !== undefined) return verdict;
      i += body.length;
    }
  }
  return undefined;
}

interface EnvSplit {
  payload: string[];
  dynamic: boolean;
}

/** Find an env split-string payload, including long options and wrappers. */
function envSplit(words: readonly Word[]): EnvSplit | undefined {
  const head = commandName(words[0]?.text ?? "");
  if (!isWrapper(head)) return undefined;
  for (let i = 0; i < words.length; i++) {
    if (commandName(words[i]?.text ?? "") !== "env") continue;
    const args = words.slice(i + 1);
    for (let j = 0; j < args.length; j++) {
      const match = /^(?:-S|--split-string=?)(.*)$/.exec(args[j]?.text ?? "");
      if (match === null) continue;
      const inline = match[1] ?? "";
      const takesNext = inline === "";
      const payload = takesNext ? (args[j + 1]?.text ?? "") : inline;
      const tail = args.slice(j + (takesNext ? 2 : 1)).map((word) => word.text);
      return { payload: [payload, ...tail], dynamic: words.some(isDynamic) };
    }
  }
  return undefined;
}

/** Judge one simple command, including nested bodies and wrapper payloads. */
function argvVerdict(
  words: readonly Word[],
  depth: number,
  heredocs: readonly string[] = [],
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
    const verdict = claudeAuthVerdictOf([payload, ...tail.map(quoteWord)].join(" "), depth + 1);
    if (verdict !== undefined) return verdict;
    if (SHELLS.has(commandName(payload))) {
      for (const body of heredocs) {
        const input = claudeAuthVerdictOf(body, depth + 1);
        if (input !== undefined) return input;
      }
    }
    return undefined;
  }
  const raw = words.map((word) => word.text);
  const unwrapped = unwrap(raw).argv;
  const lastUnwrapped = unwrapped.at(-1);
  // watch executes one quoted word as a shell command. Other wrappers pass
  // their arguments to the named program; re-parsing those arguments here
  // would turn prose such as `env echo "claude auth logout"` into a refusal.
  // parallel's single-payload form is handled by nestedVerdict below.
  if (
    commandName(words[0]?.text ?? "") === "watch" &&
    unwrapped.length === 1 &&
    lastUnwrapped !== undefined &&
    /\s/.test(lastUnwrapped)
  ) {
    return claudeAuthVerdictOf(lastUnwrapped, depth + 1);
  }
  const stripped = stripPrefix([...words]).words;
  if (stripped.length === 0) return words.some(isDynamic) ? unresolved() : undefined;
  const nested = nestedVerdict(stripped, depth);
  if (nested !== undefined) return nested;
  const verdict = invocationVerdict(stripped);
  if (verdict !== undefined) return verdict;
  // parallel takes its command as the next word. Judge only that position;
  // later words can be arguments to echo, grep, gh, or other prose.
  if (commandName(words[0]?.text ?? "") === "parallel") {
    return invocationVerdict(words.slice(1)) ?? undefined;
  }
  return undefined;
}

/** Whether wrapper stripping leaves a shell interpreter or source builtin. */
function isShellConsumer(words: readonly Word[]): boolean {
  // A plain `-I q` replacement can leave `q` in front of the shell in the
  // shared splitter. The shell word is still the command xargs will run.
  if (
    commandName(words[0]?.text ?? "") === "xargs" &&
    words.some((word, i) => i > 0 && SHELLS.has(commandName(word.text)))
  ) {
    return true;
  }
  const head = stripPrefix([...words]).words[0];
  if (head === undefined || isDynamic(head)) return false;
  const name = commandName(head.text);
  return SHELLS.has(name) || name === "source" || name === ".";
}

/** A pipeline feeds stdin directly, not through xargs' argument replacement. */
function isDirectShellConsumer(words: readonly Word[]): boolean {
  const rawHead = commandName(words[0]?.text ?? "");
  if (rawHead === "xargs" || rawHead === "parallel") return false;
  return isShellConsumer(words);
}

/** Judge stdin programs only when the command is a shell interpreter or source builtin. */
function shellInputVerdict(
  command: SimpleCommand,
  producer: SimpleCommand | undefined,
  depth: number,
): ClaudeAuthVerdict | undefined {
  if (!isShellConsumer(command.words)) return undefined;
  const stripped = stripPrefix([...command.words]).words;
  const option = shellCommandOption(stripped);
  if (option >= 0) {
    return xargsShellInputVerdict(command, producer, stripped, option, depth, inputDeps);
  }
  for (const body of command.heredocs) {
    const verdict = claudeAuthVerdictOf(body, depth + 1);
    if (verdict !== undefined) return verdict;
  }
  for (const operand of command.hereStrings) {
    if (isDynamic(operand)) return unresolved();
    const verdict = claudeAuthVerdictOf(operand.text, depth + 1);
    if (verdict !== undefined) return verdict;
  }
  if (command.piped && isDirectShellConsumer(command.words)) {
    return producer === undefined ? unresolved() : pipelineVerdict(producer, depth, inputDeps);
  }
  if (command.inputRedirect) return unresolved();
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
  for (const body of parsed.backtickSubs ?? []) {
    const verdict = claudeAuthVerdictOf(body.replace(/\\`/g, "`"), depth + 1);
    if (verdict !== undefined) return verdict;
  }
  const commands = commandWords(parsed.toks, parsed.bodies);
  let previous: SimpleCommand | undefined;
  for (const command of commands) {
    const verdict = argvVerdict(command.words, depth, command.heredocs);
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

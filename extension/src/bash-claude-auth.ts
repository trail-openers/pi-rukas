/**
 * bash-claude-auth — the Pi-free predicate for Claude Code session changes.
 *
 * Only the command position is interpreted as an invocation. Quoted prose,
 * search terms, forge bodies and here-document data stay allowed; command
 * substitutions are judged separately because the shell really runs them.
 * The lexer and wrapper splitter are shared with the write fence, so comments,
 * here-documents, dynamic words and long wrapper options follow the same rules
 * as the other guards.
 */

import { unwrap } from "./bash-destructive-write.ts";
import { type Tok, type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, stripPrefix } from "./write-fence-bash-split.ts";

const MAX_DEPTH = 4;
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const READ_ONLY_VERBS = new Set(["status", "help"]);

export type ClaudeAuthVerdict = { kind: "verb"; verb: "login" | "logout" } | { kind: "unresolved" };

/** Shell-quote a word when rebuilding an `env -S` command line. */
const quoteWord = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;

const isDynamic = (word: Word): boolean => word.dyn || word.glob === true;
const unresolved = (): ClaudeAuthVerdict => ({ kind: "unresolved" });

interface SimpleCommand {
  words: Word[];
  /** Literal or expanded heredoc bodies consumed by this simple command. */
  heredocs: string[];
  /** Here-string operands, which are data until a shell consumes them. */
  hereStrings: Word[];
  /** An input file redirect, whose contents a shell would execute. */
  inputRedirect: boolean;
  /** Whether the preceding simple command's stdout is this command's stdin. */
  piped: boolean;
}

const emptyCommand = (): SimpleCommand => ({
  words: [],
  heredocs: [],
  hereStrings: [],
  inputRedirect: false,
  piped: false,
});

/**
 * Split lexer tokens into simple commands while retaining shell stdin edges.
 * Redirect targets and here-string operands are data, not commands; heredoc
 * bodies are assigned in lexer order so a data-only consumer stays allowed.
 */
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
  const literal = (word: Word | undefined): word is Word => word !== undefined && !isDynamic(word);
  const authAt = args.findIndex((word) => literal(word) && word.text === "auth");
  const hasDynamic = args.some(isDynamic);
  if (authAt >= 0) {
    const verb = args[authAt + 1];
    if (verb === undefined) return undefined;
    if (!literal(verb)) return unresolved();
    if (verb.text === "login" || verb.text === "logout") return { kind: "verb", verb: verb.text };
    if (READ_ONLY_VERBS.has(verb.text) || verb.text.startsWith("-")) return undefined;
    // An unknown or expanded auth verb is not safe to guess at.
    return unresolved();
  }
  if (!hasDynamic) return undefined;
  // An expanded verb is not safe to guess at.
  return unresolved();
}

/** Judge one already wrapper-stripped argv. */
function invocationVerdict(words: readonly Word[]): ClaudeAuthVerdict | undefined {
  const command = words[0];
  if (command === undefined) return undefined;
  // A substitution or expansion in command position can produce any command,
  // including one with no visible operands. Its output is not provably safe.
  if (isDynamic(command)) return unresolved();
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
  return words.findIndex((word, i) => {
    if (i === 0) return false;
    return (
      /^-([a-zA-Z]*?)c/.test(word.text) ||
      word.text === "--command" ||
      word.text.startsWith("--command=")
    );
  });
}

/** Judge a shell/script command body, including attached option arguments. */
function shellBodyVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const option = shellCommandOption(words);
  if (option < 0) return undefined;
  const optionWord = words[option];
  if (optionWord === undefined) return undefined;
  const long = optionWord.text === "--command" || optionWord.text.startsWith("--command=");
  const attached = long
    ? optionWord.text.startsWith("--command=")
      ? optionWord.text.slice("--command=".length)
      : ""
    : (/^-([a-zA-Z]*?)c(.*)$/.exec(optionWord.text)?.[2] ?? "");
  if (attached !== "") {
    if (isDynamic(optionWord)) return unresolved();
    // A cluster such as `-ce` can still take its body from the next word.
    if (/^[a-zA-Z]+$/.test(attached) && words[option + 1] !== undefined) return unresolved();
    return claudeAuthVerdictOf(attached, depth + 1);
  }
  if (isDynamic(optionWord)) return unresolved();
  const body = words[option + 1];
  if (body === undefined) return undefined;
  if (isDynamic(body)) return unresolved();
  return claudeAuthVerdictOf(body.text, depth + 1);
}

/** Judge shell, eval and find bodies before judging the outer argv. */
function nestedVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const head = commandName(words[0]?.text ?? "");
  if (depth >= MAX_DEPTH) {
    if (
      (SHELLS.has(head) || head === "eval" || head === "script" || head === "find") &&
      words.some((word) => word.text.includes("claude") || isDynamic(word))
    ) {
      return unresolved();
    }
    return undefined;
  }
  if (head === "eval") {
    const args = words.slice(1);
    if (args[0]?.text === "--") args.shift();
    // eval joins its arguments and executes the result; dynamic words cannot
    // be judged after their expansion has been discarded.
    if (args.some(isDynamic)) return unresolved();
    return claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (SHELLS.has(head) || head === "script") {
    return shellBodyVerdict(words, depth);
  }
  if (head === "find") {
    for (let i = 0; i < words.length; i++) {
      if (!FIND_EXEC.has(words[i]?.text ?? "")) continue;
      const verdict = argvVerdict(execBody(words, i + 1), depth + 1);
      if (verdict !== undefined) return verdict;
    }
  }
  return undefined;
}

interface EnvSplit {
  payload: string[];
  dynamic: boolean;
}

/**
 * Find an `env -S` payload behind wrappers that really precede it. The raw
 * option precheck avoids walking every `env` prefix on ordinary commands; the
 * single unwrap pass also avoids the repeated prefix/suffix scans of a chain.
 */
function envSplit(words: readonly Word[]): EnvSplit | undefined {
  if (!words.some((word) => /^(?:-S|--split-string)/.test(word.text))) return undefined;
  // Work from the innermost env outwards. This handles long options on earlier
  // wrappers without rescanning every suffix for every ordinary env wrapper.
  for (let i = words.length - 1; i >= 0; i--) {
    if (commandName(words[i]?.text ?? "") !== "env") continue;
    if (stripPrefix(words.slice(0, i)).words.length !== 0) continue;
    const { split } = unwrap(words.slice(i).map((word) => word.text));
    if (split !== undefined) return { payload: split, dynamic: words.some(isDynamic) };
  }
  return undefined;
}

/** Judge one simple command, including nested bodies and wrapper payloads. */
function argvVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  if (words.length === 0) return undefined;
  const split = envSplit(words);
  if (split !== undefined) {
    if (split.dynamic) return unresolved();
    const [payload = "", ...tail] = split.payload;
    return claudeAuthVerdictOf([payload, ...tail.map(quoteWord)].join(" "), depth + 1);
  }
  const stripped = stripPrefix([...words]).words;
  if (stripped.length === 0) return undefined;
  // A single word holding a command (`watch 'claude auth …'`) is executed as
  // a command line rather than as one opaque argument.
  const single = stripped[0];
  if (stripped.length === 1 && single !== undefined && /\s/.test(single.text)) {
    if (isDynamic(single)) return unresolved();
    return claudeAuthVerdictOf(single.text, depth + 1);
  }
  const nested = nestedVerdict(stripped, depth);
  if (nested !== undefined) return nested;
  return invocationVerdict(stripped);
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
    // A printf format can insert each argument into the output, so judge both
    // the individual substitutions and the joined output.
    for (const arg of args) {
      const verdict = claudeAuthVerdictOf(arg.text, depth + 1);
      if (verdict !== undefined) return verdict;
    }
    return claudeAuthVerdictOf(args.map((word) => word.text).join(" "), depth + 1);
  }
  if (head === "cat") {
    // File operands make the output unknowable; stdin bodies are judgeable.
    if (args.length > 0) return unresolved();
    const bodies = [...producer.heredocs, ...producer.hereStrings.map((word) => word.text)];
    if (bodies.length === 0) return unresolved();
    for (const body of bodies) {
      const verdict = claudeAuthVerdictOf(body, depth + 1);
      if (verdict !== undefined) return verdict;
    }
    return undefined;
  }
  // An arbitrary producer can emit shell syntax; do not assume it is prose.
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
  return head !== undefined && !isDynamic(head) && SHELLS.has(commandName(head.text));
}

/** Judge stdin programs only when the command is a shell interpreter. */
function shellInputVerdict(
  command: SimpleCommand,
  producer: SimpleCommand | undefined,
  depth: number,
): ClaudeAuthVerdict | undefined {
  if (!isShellConsumer(command.words)) return undefined;
  // `-c` supplies the program; stdin is data to that program, not another program to judge.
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
  if (command.inputRedirect) return unresolved();
  if (command.piped) {
    return producer === undefined ? unresolved() : pipelineVerdict(producer, depth);
  }
  return undefined;
}

/**
 * Return the first refused or unreadable auth invocation in a bash command.
 * `undefined` means every invocation is allowed.
 */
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

/** Boolean form for callers that do not need the verb label. */
export function isClaudeAuthChange(command: string, depth = 0): boolean {
  return claudeAuthVerdictOf(command, depth) !== undefined;
}

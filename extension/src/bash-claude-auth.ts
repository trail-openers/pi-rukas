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

/**
 * Split lexer tokens into simple commands. Redirect targets and here-string
 * operands are data, not commands; heredoc bodies have already been skipped by
 * the lexer. Other operators end the current simple command.
 */
function commandWords(tokens: readonly Tok[]): Word[][] {
  const commands: Word[][] = [];
  let current: Word[] = [];
  const flush = (): void => {
    if (current.length > 0) commands.push(current);
    current = [];
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (token.kind === "word") {
      current.push(token.word);
      continue;
    }
    if (token.text === "<<") continue;
    if (token.text === "<<<" || token.text === ">" || token.text === "<" || token.text === "dup") {
      const next = tokens[i + 1];
      if (next?.kind === "word") i++;
      continue;
    }
    flush();
  }
  flush();
  return commands;
}

/** The verdict for the auth arguments of a possible `claude` invocation. */
function authVerdict(
  args: readonly Word[],
  dynamicCommand: boolean,
): ClaudeAuthVerdict | undefined {
  const literal = (word: Word | undefined): word is Word =>
    word !== undefined && !word.dyn && word.glob !== true;
  const authAt = args.findIndex((word) => literal(word) && word.text === "auth");
  const hasDynamic = args.some((word) => word.dyn || word.glob === true);
  if (authAt >= 0) {
    const verb = args[authAt + 1];
    if (verb === undefined) return undefined;
    if (!literal(verb)) return { kind: "unresolved" };
    if (verb.text === "login" || verb.text === "logout") return { kind: "verb", verb: verb.text };
    if (READ_ONLY_VERBS.has(verb.text) || verb.text.startsWith("-")) return undefined;
    // An unknown or expanded auth verb is not safe to guess at.
    return { kind: "unresolved" };
  }
  if (!hasDynamic && !dynamicCommand) return undefined;
  // A dynamic command with no operands is just a bare invocation. With literal
  // read-only operands it cannot be an auth change; every other dynamic shape
  // is refused rather than guessed at. Off-command prose never reaches here.
  if (dynamicCommand && args.length === 0) return undefined;
  if (
    dynamicCommand &&
    args.some(
      (word) => literal(word) && (READ_ONLY_VERBS.has(word.text) || word.text.startsWith("-")),
    )
  ) {
    return undefined;
  }
  return { kind: "unresolved" };
}

/** Judge one already wrapper-stripped argv. */
function invocationVerdict(words: readonly Word[]): ClaudeAuthVerdict | undefined {
  const command = words[0];
  if (command === undefined) return undefined;
  const dynamic = command.dyn || command.glob === true;
  if (!dynamic && commandName(command.text) !== "claude") return undefined;
  return authVerdict(words.slice(1), dynamic);
}

/** The body of a `find -exec` action, up to its `;` or `+` terminator. */
function execBody(words: readonly Word[], start: number): Word[] {
  const end = words.findIndex((word, i) => i >= start && (word.text === ";" || word.text === "+"));
  return words.slice(start, end < 0 ? undefined : end);
}

/** Judge shell, eval and find bodies before judging the outer argv. */
function nestedVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  const head = commandName(words[0]?.text ?? "");
  if (depth >= MAX_DEPTH) {
    if (
      (SHELLS.has(head) || head === "eval" || head === "script" || head === "find") &&
      words.some((word) => word.text.includes("claude"))
    ) {
      return { kind: "unresolved" };
    }
    return undefined;
  }
  if (head === "eval") {
    return claudeAuthVerdictOf(
      words
        .slice(1)
        .map((word) => word.text)
        .join(" "),
      depth + 1,
    );
  }
  if (SHELLS.has(head) || head === "script") {
    const option = words.findIndex((word, i) => i > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(word.text));
    const body = option >= 0 ? words[option + 1] : undefined;
    return body === undefined ? undefined : claudeAuthVerdictOf(body.text, depth + 1);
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

/** Find an `env -S` payload only behind wrappers that really precede it. */
function envSplit(words: readonly Word[]): string[] | undefined {
  for (let i = 0; i < words.length; i++) {
    if (commandName(words[i]?.text ?? "") !== "env") continue;
    // A prefix that still has a command word means this `env` is an argument
    // (`echo env -S …`), not a wrapper. An empty prefix is exactly the
    // wrapper/assignment/keyword prefix accepted by stripPrefix.
    if (stripPrefix([...words.slice(0, i)]).words.length !== 0) continue;
    const { split } = unwrap(words.slice(i).map((word) => word.text));
    if (split !== undefined) return split;
  }
  return undefined;
}

/** Judge one simple command, including nested bodies and wrapper payloads. */
function argvVerdict(words: readonly Word[], depth: number): ClaudeAuthVerdict | undefined {
  if (words.length === 0) return undefined;
  const split = envSplit(words);
  if (split !== undefined) {
    const [payload = "", ...tail] = split;
    return claudeAuthVerdictOf([payload, ...tail.map(quoteWord)].join(" "), depth + 1);
  }
  const stripped = stripPrefix([...words]).words;
  if (stripped.length === 0) return undefined;
  // A single word holding a command (`watch 'claude auth …'`) is executed as
  // a command line rather than as one opaque argument.
  if (stripped.length === 1 && /\s/.test(stripped[0]?.text ?? "")) {
    return claudeAuthVerdictOf(stripped[0]?.text ?? "", depth + 1);
  }
  const nested = nestedVerdict(stripped, depth);
  if (nested !== undefined) return nested;
  return invocationVerdict(stripped);
}

/**
 * Return the first refused or unreadable auth invocation in a bash command.
 * `undefined` means every invocation is allowed.
 */
export function claudeAuthVerdictOf(command: string, depth = 0): ClaudeAuthVerdict | undefined {
  if (depth > MAX_DEPTH) return command.includes("claude") ? { kind: "unresolved" } : undefined;
  const parsed = lex(command);
  if (parsed === undefined) return command.includes("claude") ? { kind: "unresolved" } : undefined;
  for (const body of parsed.subs) {
    const verdict = claudeAuthVerdictOf(body, depth + 1);
    if (verdict !== undefined) return verdict;
  }
  for (const words of commandWords(parsed.toks)) {
    const verdict = argvVerdict(words, depth);
    if (verdict !== undefined) return verdict;
  }
  return undefined;
}

/** Boolean form for callers that do not need the verb label. */
export function isClaudeAuthChange(command: string, depth = 0): boolean {
  return claudeAuthVerdictOf(command, depth) !== undefined;
}

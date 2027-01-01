/**
 * git-config-write-heredoc — the heredoc bodies a shell executes from stdin.
 *
 * A quoted delimiter makes a heredoc body data to an ordinary command, but a
 * shell with no `-c` script reads its program from standard input. The git
 * config classifier must keep judging that program while treating quoted bodies
 * of other commands as data.
 */

import { bodyCarryingHead, decodedBodies } from "./headless-driver-bodies.ts";
import { type Tok, type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, stripPrefix, xargsPlaceholders } from "./write-fence-bash-split.ts";

const STDIN_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const SHELL_C_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/;
const SHELL_S_FLAG = /^-[a-zA-Z]*s[a-zA-Z]*$/;
const SHELL_VALUE_OPTIONS = new Set(["-o", "-O", "--init-file", "--rcfile", "--eval"]);
const STATEMENT_SEPARATORS = new Set(["&&", "||", "|", "|&", ";", "&", "\n"]);
const COMPOUND_END = new Set(["}", "fi", "done", "esac"]);
const LOOP_START = new Set(["for", "while", "until", "select"]);
const REDIRECT = new Set([">", ">>", ">|", "dup", "<", "<<<", "<<"]);

interface StdinStep {
  words: Word[];
  redirected: boolean;
  /** Token index of the last heredoc supplying this command's stdin. */
  owner?: number;
}

/** Split commands while retaining which command owns each stdin redirect. */
function stdinSteps(toks: readonly Tok[], offset = 0): StdinStep[] {
  const out: StdinStep[] = [];
  let words: Word[] = [];
  let redirected = false;
  let owner: number | undefined;
  const finish = (): void => {
    out.push({ words, redirected, owner });
    words = [];
    redirected = false;
    owner = undefined;
  };
  for (let k = 0; k < toks.length; k++) {
    const token = toks[k];
    if (token === undefined) continue;
    if (token.kind === "word") {
      words.push(token.word);
      continue;
    }
    if (token.text === "<<") {
      redirected = true;
      owner = offset + k;
      continue;
    }
    if (token.text === "<" || token.text === "<<<") {
      redirected = true;
      owner = undefined;
      if (toks[k + 1]?.kind === "word") k++;
      continue;
    }
    if (token.text === ">" || token.text === ">>" || token.text === ">|" || token.text === "dup") {
      if (toks[k + 1]?.kind === "word") k++;
      continue;
    }
    finish();
  }
  finish();
  return out;
}

/** Whether a command inherits the heredoc at `at`, rather than reading its own stdin. */
function stepsReadStdin(toks: readonly Tok[], offset: number, at: number): boolean {
  return stdinSteps(toks, offset).some((step) => {
    if (step.owner === at) return commandReadsStdin(step.words);
    if (step.redirected) return false;
    return commandReadsStdin(step.words);
  });
}

/** Whether a nested command inherits the outer stdin without redirecting it itself. */
function inheritedStepsReadStdin(toks: readonly Tok[], depth: number): boolean {
  return stdinSteps(toks).some((step) => !step.redirected && commandReadsStdin(step.words, depth));
}

/** Nested wrappers are followed only to this depth; beyond it the answer fails closed. */
const MAX_NESTED_SHELLS = 4;

/** Placeholders a heredoc-fed xargs template may substitute. */
function xargsScriptPlaceholders(words: Word[], xargsAt: number): string[] {
  const args = words.slice(xargsAt + 1);
  const out = new Set(xargsPlaceholders(args));
  for (let k = 0; k < args.length; k++) {
    const text = args[k]?.text ?? "";
    const next = args[k + 1]?.text;
    if (text === "-I" || text === "-i" || text === "--replace") {
      out.add("{}");
      if (next !== undefined && /^(?:\{\}|[-%+^@#~]+)/.test(next)) out.add(next);
    }
    const attached = /^(?:-I|-i|--replace)=?(.*)$/.exec(text);
    if (attached?.[1] !== undefined && attached[1] !== "") out.add(attached[1]);
  }
  return [...out];
}

/** Whether a literal shell command string can read the outer heredoc as a script. */
function scriptReadsStdin(word: Word, depth: number): boolean {
  if (word.dyn) return true;
  const parsed = lex(word.text);
  if (parsed === undefined) return true;
  return inheritedStepsReadStdin(parsed.toks, depth + 1);
}

/** Whether a wrapper such as eval hands its heredoc to a shell as a program. */
function nestedShellStdin(words: Word[], depth: number): boolean {
  return decodedBodies([words.map((word) => word.text)]).some(({ body }) => {
    const parsed = lex(body);
    if (parsed === undefined) return true;
    return inheritedStepsReadStdin(parsed.toks, depth + 1);
  });
}

/** Whether one simple command executes its standard input as a shell script. */
function commandReadsStdin(words: Word[], depth = 0): boolean {
  if (depth >= MAX_NESTED_SHELLS) return true;
  const { words: argv } = stripPrefix(words);
  const head = argv[0];
  if (head === undefined) return false;
  // A dynamic head cannot prove the body is inert data rather than a shell script.
  if (head.dyn) return true;
  const name = commandName(head.text);
  if (!STDIN_SHELLS.has(name)) {
    return bodyCarryingHead(name) ? nestedShellStdin(words, depth) : false;
  }

  const headAt = words.indexOf(head);
  const xargsAt = words.findIndex(
    (word, index) => index < headAt && commandName(word.text) === "xargs",
  );
  const xargs = xargsAt >= 0;
  const args = argv.slice(1);
  let commandStringAt = -1;
  let optionValue = false;
  for (let k = 0; k < args.length; k++) {
    const word = args[k];
    if (word === undefined) continue;
    if (optionValue) {
      optionValue = false;
      continue;
    }
    if (word.text === "--" || !word.text.startsWith("-") || word.text === "-") break;
    if (SHELL_C_FLAG.test(word.text)) {
      commandStringAt = k;
      break;
    }
    if (SHELL_VALUE_OPTIONS.has(word.text)) optionValue = true;
  }

  if (commandStringAt >= 0) {
    const script = args[commandStringAt + 1];
    if (!xargs) return script === undefined || scriptReadsStdin(script, depth);
    // xargs supplies its input as arguments, not as the shell's stdin. It runs
    // each input line as the script only when the template substitutes it.
    if (script === undefined) return false;
    const placeholders = xargsScriptPlaceholders(words, xargsAt);
    return script.dyn || placeholders.some((placeholder) => script.text.includes(placeholder));
  }

  // Without -c, xargs supplies its input as arguments rather than as bash's stdin.
  if (xargs) return false;
  if (
    args.some(
      (word, index) =>
        word.text === "/dev/stdin" && !SHELL_VALUE_OPTIONS.has(args[index - 1]?.text ?? ""),
    )
  ) {
    return true;
  }
  if (args.some((word) => word.dyn)) return true;
  const script = args.find(
    (word, index) =>
      !word.text.startsWith("-") && !SHELL_VALUE_OPTIONS.has(args[index - 1]?.text ?? ""),
  );
  return script === undefined || args.some((word) => SHELL_S_FLAG.test(word.text));
}

/** Find the opening keyword paired with a compound command's closing keyword. */
function compoundOpen(toks: readonly Tok[], close: number): number {
  const token = toks[close];
  if (token?.kind !== "word") return -1;
  const closing = token.word.text;
  const opening =
    closing === "}" ? "{" : closing === "fi" ? "if" : closing === "esac" ? "case" : undefined;
  let depth = 0;
  for (let k = close - 1; k >= 0; k--) {
    const candidate = toks[k];
    if (candidate?.kind !== "word") continue;
    const word = candidate.word.text;
    if (opening !== undefined) {
      if (word === closing) depth++;
      if (word === opening) {
        if (depth === 0) return k;
        depth--;
      }
    } else {
      if (word === "done") depth++;
      if (LOOP_START.has(word)) {
        if (depth === 0) return k;
        depth--;
      }
    }
  }
  return -1;
}

/** Whether a heredoc is attached to a compound command rather than a later simple command. */
function compoundReadsStdin(toks: readonly Tok[], at: number, end: number): boolean {
  let close = -1;
  for (let k = at - 1; k >= 0; k--) {
    const token = toks[k];
    if (token?.kind === "word" && COMPOUND_END.has(token.word.text)) {
      close = k;
      break;
    }
    if (token?.kind === "op" && (token.text === ";" || STATEMENT_SEPARATORS.has(token.text)))
      return false;
  }
  if (close < 0) return false;
  const previous = toks[close - 1];
  const validPrevious =
    (previous?.kind === "op" && [";", "\n", "(", ")"].includes(previous.text)) ||
    (previous?.kind === "word" && ["then", "do", "else", "elif"].includes(previous.word.text));
  if (!validPrevious) return false;
  for (let k = close + 1; k < at; k++) {
    const token = toks[k];
    if (token?.kind === "word") continue;
    if (token?.kind === "op" && REDIRECT.has(token.text)) continue;
    return false;
  }
  const open = compoundOpen(toks, close);
  if (open < 0) return false;
  let start = 0;
  for (let k = open - 1; k >= 0; k--) {
    const token = toks[k];
    if (token?.kind === "op" && (token.text === "(" || STATEMENT_SEPARATORS.has(token.text))) {
      start = k + 1;
      break;
    }
  }
  return stepsReadStdin(toks.slice(start, end), start, at);
}

/**
 * Whether the heredoc at token `at` is stdin to a command that executes it.
 * The backward walk finds the current simple command or enclosing subshell;
 * the forward walk stops at the next statement and notices a later stdin
 * redirect, which overrides this heredoc.
 */
function readsStdinAt(toks: readonly Tok[], at: number): boolean {
  let start = 0;
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    const token = toks[k];
    if (token?.kind !== "op") continue;
    if (token.text === ")") {
      depth++;
      continue;
    }
    if (token.text === "(") {
      if (depth > 0) {
        depth--;
        continue;
      }
      start = k + 1;
      break;
    }
    if (depth === 0 && STATEMENT_SEPARATORS.has(token.text)) {
      start = k + 1;
      break;
    }
  }

  let end = toks.length;
  let overridden = false;
  depth = 0;
  for (let k = at + 1; k < toks.length; k++) {
    const token = toks[k];
    if (token?.kind !== "op") continue;
    if (token.text === "(") {
      depth++;
      continue;
    }
    if (token.text === ")") {
      if (depth > 0) {
        depth--;
        continue;
      }
      end = k;
      break;
    }
    if (depth === 0 && STATEMENT_SEPARATORS.has(token.text)) {
      end = k;
      break;
    }
    if (depth === 0 && (token.text === "<" || token.text === "<<<" || token.text === "<<")) {
      overridden = true;
    }
  }
  if (overridden) return false;
  if (stepsReadStdin(toks.slice(start, end), start, at)) return true;
  return compoundReadsStdin(toks, at, end);
}

/**
 * Indexes of heredoc bodies consumed as a shell's standard-input program.
 * `<<` tokens and bodies have the same order.
 */
export function shellStdinBodies(toks: readonly Tok[]): Set<number> {
  const out = new Set<number>();
  let body = 0;
  for (let k = 0; k < toks.length; k++) {
    const token = toks[k];
    if (token?.kind === "op" && token.text === "<<") {
      if (readsStdinAt(toks, k)) out.add(body);
      body++;
    }
  }
  return out;
}

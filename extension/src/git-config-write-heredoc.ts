/**
 * git-config-write-heredoc — the heredoc bodies a shell executes from stdin.
 *
 * A quoted delimiter makes a heredoc body data to an ordinary command, but a
 * shell with no `-c` script reads its program from standard input. The git
 * config classifier must keep judging that program while treating quoted bodies
 * of other commands as data.
 */

import { decodedBodies } from "./headless-driver-bodies.ts";
import { type Tok, type Word, lex } from "./write-fence-bash-lex.ts";
import { commandName, operandsWith, stripPrefix } from "./write-fence-bash-split.ts";

const STDIN_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "csh", "tcsh"]);
// These commands consume standard input as data, never as a program. Everything
// else fails closed: an unfamiliar interpreter may execute the heredoc.
const STDIN_DATA_COMMANDS = new Set(["cat", "echo", "printf", "true", "false", "test", "["]);
const NON_COMMAND_WORDS = new Set([
  "for",
  "while",
  "until",
  "select",
  "case",
  "fi",
  "done",
  "esac",
]);
const STDIN_FD_OPERAND = /^\/(?:dev|proc\/self)\/fd\/0+$/;
const SHELL_C_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/;
const SHELL_S_FLAG = /^-[a-zA-Z]*s[a-zA-Z]*$/;
const PRIVILEGE_SHELL_WRAPPERS = new Set(["sudo", "doas"]);
const PRIVILEGE_SHELL_FLAG = /^(?:-[a-zA-Z]*s[a-zA-Z]*|--shell)$/;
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

/** The target of an input descriptor duplication in the lexer's `<`, `&`, word tokens. */
function inputFdDuplication(toks: readonly Tok[], at: number): Word | undefined {
  const redirect = toks[at];
  const ampersand = toks[at + 1];
  const target = toks[at + 2];
  if (
    redirect?.kind !== "op" ||
    redirect.text !== "<" ||
    ampersand?.kind !== "op" ||
    ampersand.text !== "&" ||
    target?.kind !== "word"
  ) {
    return undefined;
  }
  return target.word;
}

/** Whether a literal input fd duplication replaces stdin; unknown targets stay fail-closed. */
function replacesStdin(word: Word): boolean {
  return !word.dyn && (word.text === "-" || (/^\d+$/.test(word.text) && !/^0+$/.test(word.text)));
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
    const fdDuplication = inputFdDuplication(toks, k);
    if (fdDuplication !== undefined) {
      if (replacesStdin(fdDuplication)) {
        redirected = true;
        owner = undefined;
      }
      k += 2;
      continue;
    }
    if (token.text === "<<") {
      redirected = true;
      owner = offset + k;
      continue;
    }
    if (token.text === "<" || token.text === "<<<") {
      const target = toks[k + 1];
      // `< /dev/stdin` reopens the current stdin; it does not redirect it away.
      // Keep any earlier heredoc ownership, or the absence of one, intact.
      if (
        token.text === "<" &&
        target?.kind === "word" &&
        !target.word.dyn &&
        isStdinFileOperand(target.word.text)
      ) {
        k++;
        continue;
      }
      redirected = true;
      owner = undefined;
      if (target?.kind === "word") k++;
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
function inheritedStepsReadStdin(
  toks: readonly Tok[],
  depth: number,
  subs: readonly string[] = [],
): boolean {
  if (depth >= MAX_NESTED_SHELLS) return true;
  // A substitution in even a redirect target runs with the inherited stdin.
  if (toks.some((token) => token.kind === "word" && token.word.dyn)) return true;
  // Substitutions in a heredoc body do not mark a command word dynamic. They
  // still inherit the shell's stdin, so inspect those bodies as commands too.
  for (const sub of subs) {
    const parsed = lex(sub);
    if (parsed === undefined || inheritedStepsReadStdin(parsed.toks, depth + 1, parsed.subs)) {
      return true;
    }
  }
  return stdinSteps(toks).some((step) => !step.redirected && commandReadsStdin(step.words, depth));
}

/** Nested wrappers are followed only to this depth; beyond it the answer fails closed. */
const MAX_NESTED_SHELLS = 4;

/** Whether a shell operand names standard input rather than a script file. */
function isStdinFileOperand(text: string): boolean {
  return text === "/dev/stdin" || STDIN_FD_OPERAND.test(text.replace(/\/+/g, "/"));
}

/** Whether a literal shell command string can read the outer heredoc as a script. */
function scriptReadsStdin(word: Word, depth: number): boolean {
  if (word.dyn) return true;
  const parsed = lex(word.text);
  if (parsed === undefined) return true;
  return inheritedStepsReadStdin(parsed.toks, depth + 1, parsed.subs);
}

/** Whether a wrapper such as eval hands its heredoc to a shell as a program. */
function nestedShellStdin(words: Word[], depth: number): boolean {
  // Use the wrapper-stripped words and retain the dynamic check in the caller:
  // decoding plain strings here would erase a dynamic eval operand.
  return decodedBodies([words.map((word) => word.text)]).some(({ body }) => {
    const parsed = lex(body);
    if (parsed === undefined) return true;
    return inheritedStepsReadStdin(parsed.toks, depth + 1, parsed.subs);
  });
}

/** Whether one simple command executes its standard input as a shell script. */
function commandReadsStdin(words: Word[], depth = 0): boolean {
  if (depth >= MAX_NESTED_SHELLS) return true;
  // A dynamic word can become a command, an option, or a script operand. Do
  // not erase that possibility by decoding only its static text.
  if (words.some((word) => word.dyn)) return true;
  const { words: argv } = stripPrefix(words);
  const head = argv[0];
  if (head === undefined) {
    // A privilege wrapper's -s/--shell option can leave no command word after
    // stripPrefix, while still making the shell read its program from stdin.
    return (
      words.some((word) => PRIVILEGE_SHELL_WRAPPERS.has(commandName(word.text))) &&
      words.some((word) => PRIVILEGE_SHELL_FLAG.test(word.text))
    );
  }
  const name = commandName(head.text);
  if (name === "eval") return nestedShellStdin(argv, depth);
  if (!STDIN_SHELLS.has(name)) {
    if (NON_COMMAND_WORDS.has(name)) return false;
    return !STDIN_DATA_COMMANDS.has(name);
  }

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
    return script === undefined || scriptReadsStdin(script, depth);
  }

  // With no -c script, a shell reads a named file rather than stdin, except
  // for the standard-input file aliases and an explicit -s option.
  if (args.some((word) => isStdinFileOperand(word.text))) return true;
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

/** The end of the pipeline beginning at `from`, excluding the next statement. */
function pipelineEnd(toks: readonly Tok[], from: number): number {
  let depth = 0;
  for (let k = from; k < toks.length; k++) {
    const token = toks[k];
    if (token?.kind !== "op") continue;
    if (token.text === "(") {
      depth++;
      continue;
    }
    if (token.text === ")") {
      if (depth === 0) return k;
      depth--;
      continue;
    }
    if (depth === 0 && token.text === "&" && inputFdDuplication(toks, k - 1) !== undefined) {
      continue;
    }
    if (
      depth === 0 &&
      STATEMENT_SEPARATORS.has(token.text) &&
      token.text !== "|" &&
      token.text !== "|&"
    ) {
      return k;
    }
  }
  return toks.length;
}

/** Whether a simple command copies its standard input to its standard output. */
function copiesStdinToStdout(words: Word[]): boolean {
  const { words: argv } = stripPrefix(words);
  if (argv[0] === undefined || commandName(argv[0].text) !== "cat") return false;
  return operandsWith(argv.slice(1), []).every(
    (word) => word.text === "-" || isStdinFileOperand(word.text),
  );
}

/** Whether a heredoc is copied through a pipeline to a command reading stdin. */
function pipelineStepsReadStdin(toks: readonly Tok[], offset: number, at: number): boolean {
  const steps = stdinSteps(toks, offset);
  const owner = steps.findIndex((step) => step.owner === at);
  if (owner < 0 || !copiesStdinToStdout(steps[owner]?.words ?? [])) return false;
  for (let k = owner + 1; k < steps.length; k++) {
    const step = steps[k];
    if (step === undefined || step.redirected) return false;
    if (commandReadsStdin(step.words)) return true;
    if (!copiesStdinToStdout(step.words)) return false;
  }
  return false;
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
    if (depth === 0 && token.text === "&" && inputFdDuplication(toks, k - 1) !== undefined) {
      continue;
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
    if (depth === 0 && (token.text === "|" || token.text === "|&")) {
      const endOfPipeline = pipelineEnd(toks, k);
      if (pipelineStepsReadStdin(toks.slice(start, endOfPipeline), start, at)) return true;
    }
    if (depth === 0 && STATEMENT_SEPARATORS.has(token.text)) {
      end = k;
      break;
    }
    const fdDuplication = inputFdDuplication(toks, k);
    if (fdDuplication !== undefined) {
      if (replacesStdin(fdDuplication)) overridden = true;
      k += 2;
      continue;
    }
    if (depth === 0 && (token.text === "<" || token.text === "<<<" || token.text === "<<")) {
      overridden = true;
    }
  }
  if (overridden) return false;
  const statement = toks.slice(start, end);
  // Redirect targets are not command words, but a substitution in one still
  // inherits this stdin and can execute the body.
  if (statement.some((token) => token.kind === "word" && token.word.dyn)) return true;
  if (stepsReadStdin(statement, start, at)) return true;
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

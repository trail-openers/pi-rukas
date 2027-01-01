/**
 * write-fence-bash-words — the scanning helpers under the bash lexer (#1655).
 *
 * Each function takes the command text and a position, and returns the position
 * after the construct it scanned, or -1 when the construct is not closed (the
 * command does not lex). Nothing here decides what a word means; that is the
 * lexer's job. The one exception is `dollarExpansion`, which says whether a `$`
 * expansion is static (`$HOME`) or only known at run time.
 */

import { homeDir } from "./write-fence-path.ts";

/** A process substitution and the command whose output or input it connects. */
export interface ProcessSubstitution {
  body: string;
  direction: "<" | ">";
}

/** What a `$` expansion means to the fence: the text it stands for, and whether that text is unknowable. */
export interface Expansion {
  /** Position after the expansion, or -1 when it is not closed. */
  end: number;
  /** The static text (`$HOME` is the home directory); the raw source for a run-time expansion. */
  text: string;
  /** The value is only known when the command runs, so a path built from it cannot be judged. */
  dyn: boolean;
  /** Command and process-substitution bodies nested in a parameter expansion. */
  subs?: string[];
  /** Process substitutions nested in a parameter expansion, with their input direction. */
  processSubs?: ProcessSubstitution[];
}

/** The single-character escapes bash resolves inside `$'…'`. */
const ANSI_SIMPLE = new Map<string, string>([
  ["a", "\x07"],
  ["b", "\b"],
  ["e", "\x1b"],
  ["E", "\x1b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["v", "\v"],
  ["\\", "\\"],
  ["'", "'"],
  ['"', '"'],
  ["?", "?"],
]);

/** Numeric escapes of `$'…'`: octal `\nnn`, hex `\xHH`, and Unicode `\uHHHH` / `\UHHHHHHHH`. */
const ANSI_NUMERIC = /^(?:[0-7]{1,3}|x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|U[0-9A-Fa-f]{1,8})/;

/**
 * The text of an ANSI-C quoted body (`$'…'`, without its quotes). Unknown escapes
 * keep their backslash, as bash does. Undefined when a numeric escape names no
 * code point, which the lexer treats as a command it cannot read.
 */
export function decodeAnsiC(raw: string): string | undefined {
  let out = "";
  for (let k = 0; k < raw.length; k++) {
    const c = raw[k] ?? "";
    if (c !== "\\" || k + 1 >= raw.length) {
      out += c;
      continue;
    }
    const nx = raw[k + 1] ?? "";
    const simple = ANSI_SIMPLE.get(nx);
    if (simple !== undefined) {
      out += simple;
      k++;
      continue;
    }
    const m = ANSI_NUMERIC.exec(raw.slice(k + 1));
    if (m) {
      const digits = m[0];
      const isHex = digits[0] === "x" || digits[0] === "u" || digits[0] === "U";
      const code = isHex ? Number.parseInt(digits.slice(1), 16) : Number.parseInt(digits, 8);
      if (!Number.isFinite(code) || code > 0x10ffff) return undefined;
      out += String.fromCodePoint(isHex ? code : code & 0xff);
      k += digits.length;
      continue;
    }
    out += "\\";
  }
  return out;
}

/** `src[i]` is a backtick. The position after its closing backtick, or -1. */
export function skipBacktick(src: string, i: number): number {
  for (let k = i + 1; k < src.length; ) {
    const c = src[k];
    if (c === "\\") k += 2;
    else if (c === "`") return k + 1;
    else k++;
  }
  return -1;
}

/** `src[i]` is a double quote. The position after its closing quote, or -1. */
export function skipDoubleQuoted(src: string, i: number): number {
  for (let k = i + 1; k < src.length; ) {
    const c = src[k];
    if (c === '"') return k + 1;
    if (c === "\\") k += 2;
    else if (c === "$" && src[k + 1] === "(") k = skipSubst(src, k);
    else if (c === "`") k = skipBacktick(src, k);
    else k++;
    if (k < 0) return -1;
  }
  return -1;
}

/**
 * `src[i]` is the `$` of `$(`. The position after the matching `)`, or -1. Quotes
 * and nested substitutions are skipped as units, so a `)` inside them does not close it.
 */
export function skipSubst(src: string, i: number): number {
  if (src[i] !== "$" || src[i + 1] !== "(") return -1;
  return skipParenthesized(src, i + 1);
}

/** `src[i]` is the `<` or `>` of a process substitution. */
export function skipProcessSubst(src: string, i: number): number {
  if ((src[i] !== "<" && src[i] !== ">") || src[i + 1] !== "(") return -1;
  return skipParenthesized(src, i + 1);
}

interface CaseContext {
  depth: number;
  in: boolean;
  pattern: boolean;
}

/** Whether `word` starts at a shell word boundary at `at`. */
function keywordAt(src: string, at: number, word: string): boolean {
  const before = src[at - 1] ?? "";
  const after = src[at + word.length] ?? "";
  return (
    src.startsWith(word, at) &&
    (at === 0 || /[\s;(|&]/.test(before)) &&
    (after === "" || /[\s;)|&]/.test(after))
  );
}

/** Whether a keyword is at a command position rather than an argument. */
function commandKeywordAt(src: string, open: number, at: number, word: string): boolean {
  if (!keywordAt(src, at, word)) return false;
  let previous = at - 1;
  while (previous > open && /\s/.test(src[previous] ?? "")) previous--;
  if (previous <= open || /[;(|&{!]/.test(src[previous] ?? "")) return true;
  const priorWord = /([A-Za-z]+)\s*$/.exec(src.slice(open + 1, at))?.[1];
  return (
    priorWord !== undefined &&
    ["then", "do", "else", "elif", "if", "while", "until"].includes(priorWord)
  );
}

/** Skip a parenthesized body whose opening parenthesis is at `open`. */
function skipParenthesized(src: string, open: number): number {
  let depth = 1;
  const cases: CaseContext[] = [];
  for (let k = open + 1; k < src.length; ) {
    const c = src[k];
    if (c === "\\") {
      k += 2;
      continue;
    }
    if (c === "'") {
      const close = src.indexOf("'", k + 1);
      if (close < 0) return -1;
      k = close + 1;
      continue;
    }
    if (c === '"') k = skipDoubleQuoted(src, k);
    else if (c === "`") k = skipBacktick(src, k);
    else if (c === "$" && src[k + 1] === "(") {
      k = skipSubst(src, k);
    } else {
      if (commandKeywordAt(src, open, k, "case")) {
        cases.push({ depth, in: false, pattern: false });
        k += 4;
        continue;
      }
      const current = cases[cases.length - 1];
      if (current?.depth === depth) {
        if (current.in && current.pattern && c === ")") {
          current.pattern = false;
          k++;
          continue;
        }
        if (current.in && !current.pattern && c === ";") {
          const terminator =
            src[k + 1] === ";" ? (src[k + 2] === "&" ? 3 : 2) : src[k + 1] === "&" ? 2 : 0;
          if (terminator > 0) {
            current.pattern = true;
            k += terminator;
            continue;
          }
        }
        if (current.in && commandKeywordAt(src, open, k, "esac")) {
          cases.pop();
          k += 4;
          continue;
        }
        if (!current.in && keywordAt(src, k, "in")) {
          current.in = true;
          current.pattern = true;
          k += 2;
          continue;
        }
      }
      if (c === "(") depth++;
      if (c === ")" && --depth === 0) return k + 1;
      k++;
    }
    if (k < 0) return -1;
  }
  return -1;
}

interface ParameterExpansion {
  end: number;
  subs: string[];
  processSubs: ProcessSubstitution[];
}

/**
 * Find a `${...}` expansion's end and the command/process substitutions in its word.
 * The outer lexer keeps the expansion in one dynamic word, but substitutions
 * nested in its value still execute and need their own verdict.
 */
function parameterExpansion(
  src: string,
  start: number,
  inDoubleQuotes = false,
): ParameterExpansion | undefined {
  const subs: string[] = [];
  const processSubs: ProcessSubstitution[] = [];
  let quote: '"' | "'" | null = null;
  for (let i = start + 2; i < src.length; ) {
    const ch = src[i] ?? "";
    const doubleQuoted = inDoubleQuotes || quote === '"';
    if (quote === "'") {
      if (ch === "'") quote = null;
      i++;
      continue;
    }
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === '"' && ch === '"') {
      quote = null;
      i++;
      continue;
    }
    if (quote === null && !doubleQuoted && (ch === "'" || ch === '"')) {
      quote = ch;
      i++;
      continue;
    }
    if (!doubleQuoted && (ch === "<" || ch === ">") && src[i + 1] === "(") {
      const end = skipProcessSubst(src, i);
      if (end < 0) return undefined;
      const body = src.slice(i + 2, end - 1);
      subs.push(body);
      processSubs.push({ body, direction: ch });
      i = end;
      continue;
    }
    if (ch === "`") {
      const end = skipBacktick(src, i);
      if (end < 0) return undefined;
      subs.push(src.slice(i + 1, end - 1));
      i = end;
      continue;
    }
    if (ch === "$" && src[i + 1] === "(") {
      const end = skipSubst(src, i);
      if (end < 0) return undefined;
      subs.push(src.slice(i + 2, end - 1));
      i = end;
      continue;
    }
    if (ch === "$" && src[i + 1] === "{") {
      const nested = parameterExpansion(src, i, doubleQuoted);
      if (nested === undefined) return undefined;
      subs.push(...nested.subs);
      processSubs.push(...nested.processSubs);
      i = nested.end;
      continue;
    }
    if (ch === "}" && quote === null) return { end: i + 1, subs, processSubs };
    i++;
  }
  return undefined;
}

/**
 * The `$` expansion at `src[k]`, when it is one the fence reads. `$(…)` and
 * backticks are substitutions, handled by the lexer (they carry a command body).
 * Undefined for a literal `$`, and for `$'…'` (the lexer decodes that one) and
 * `$"…"` (a plain double-quoted string).
 */
export function dollarExpansion(
  src: string,
  k: number,
  inDoubleQuotes = false,
): Expansion | undefined {
  const rest = src.slice(k);
  if (rest.startsWith("$'")) return undefined;
  if (rest.startsWith('$"')) return { end: k + 1, text: "", dyn: false };
  if (/^\$HOME(?![A-Za-z0-9_])/.test(rest)) return { end: k + 5, text: homeDir(), dyn: false };
  if (rest.startsWith("${HOME}")) return { end: k + 7, text: homeDir(), dyn: false };
  if (rest.startsWith("${")) {
    const expansion = parameterExpansion(src, k, inDoubleQuotes);
    return expansion === undefined
      ? { end: -1, text: "", dyn: true }
      : {
          end: expansion.end,
          text: src.slice(k, expansion.end),
          dyn: true,
          subs: expansion.subs,
          processSubs: expansion.processSubs,
        };
  }
  const name = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?!$-])/.exec(rest);
  if (name) return { end: k + name[0].length, text: name[0], dyn: true };
  return undefined;
}

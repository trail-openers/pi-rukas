/** Wrapper and command-position parsing for the Claude auth predicate. */

import type { Word } from "./write-fence-bash-lex.ts";
import {
  ASSIGNMENT,
  KEYWORDS,
  VALUE_OPTIONS,
  commandName,
  isWrapper,
  wrapperArgCount,
} from "./write-fence-bash-split.ts";

export interface AuthPrefix {
  words: Word[];
  /** A wrapper which executes one quoted word as a shell program. */
  payload: boolean;
}

const TIME_VALUE_OPTIONS = new Set(["-f", "-o", "--format", "--output"]);
const SUDO_VALUE_OPTIONS = new Set([...(VALUE_OPTIONS.sudo ?? []), "-T", "--command-timeout"]);
const WATCH_VALUE_OPTIONS = new Set(["-n", "--interval"]);
const WATCH_OPTIONAL_VALUES = new Set(["always", "never", "exit"]);
const XARGS_VALUE_OPTIONS = new Set(VALUE_OPTIONS.xargs ?? []);
const PARALLEL_VALUE_OPTIONS = new Set([
  "-a",
  "--arg-file",
  "-j",
  "--jobs",
  "-P",
  "--max-procs",
  "-N",
  "--max-lines",
  "-d",
  "-n",
  "--max-args",
  "-X",
  "--replace",
  "-S",
  "-I",
  "-T",
  "--termseq",
  "--delay",
  "--timeout",
  "-r",
  "--nice",
  "--ionice",
  "--sshlogin",
  "--sshlogin-file",
  "--workdir",
  "--return",
  "--cleanup",
  "--link",
  "--copy",
  "--move",
  "--results",
  "--logfile",
  "--joblog",
  "--header",
  "--header-file",
  "--jobname",
  "--pipepart",
  "--round-robin",
]);
const PARALLEL_BOOLEAN_OPTIONS = new Set([
  "-q",
  "--quote",
  "--will-cite",
  "--no-notice",
  "--no-run-if-empty",
  "--halt-on-error",
  "--silent",
  "--quiet",
  "--debug",
  "--trace",
  "--shell",
  "--transfer",
  "--null",
  "--seq",
  "--pipe",
  "--verbose",
  "--dry-run",
  "--bar",
  "--eta",
  "--progress",
  "--tag",
  "--keep-order",
  "--halt",
  "--nowait",
  "--resume",
]);

function longName(word: string): string | undefined {
  const equals = word.indexOf("=");
  return equals < 0 ? undefined : word.slice(0, equals);
}

function attachedValue(word: string, options: ReadonlySet<string>): boolean {
  return word.length > 2 && !word.startsWith("--") && options.has(word.slice(0, 2));
}

function stripTime(words: readonly Word[]): Word[] {
  let at = 1;
  while (at < words.length) {
    const text = words[at]?.text ?? "";
    if (text === "--") {
      at++;
      break;
    }
    if (!text.startsWith("-") || text === "-") break;
    const long = longName(text);
    if (TIME_VALUE_OPTIONS.has(text) || (long !== undefined && TIME_VALUE_OPTIONS.has(long))) {
      at += long === undefined ? 2 : 1;
      continue;
    }
    at++;
  }
  return [...words.slice(at)];
}

function stripWatch(words: readonly Word[]): Word[] {
  let at = 1;
  while (at < words.length) {
    const text = words[at]?.text ?? "";
    if (text === "--") {
      at++;
      break;
    }
    if (!text.startsWith("-") || text === "-") break;
    const long = longName(text);
    if (WATCH_VALUE_OPTIONS.has(text)) {
      at += 2;
      continue;
    }
    if (long !== undefined && WATCH_VALUE_OPTIONS.has(long)) {
      at++;
      continue;
    }
    if (text === "-q" || text === "--equexit" || text === "-d" || text === "--differences") {
      const next = words[at + 1]?.text ?? "";
      at += /^\d+(?:\.\d+)?[smhd]?$/.test(next) || WATCH_OPTIONAL_VALUES.has(next) ? 2 : 1;
      continue;
    }
    if (long === "--equexit" || long === "--differences") {
      at++;
      continue;
    }
    at++;
  }
  return [...words.slice(at)];
}

function stripSudo(words: readonly Word[]): Word[] {
  let at = 1;
  while (at < words.length) {
    const text = words[at]?.text ?? "";
    if (text === "--") {
      at++;
      break;
    }
    if (!text.startsWith("-") || text === "-") break;
    const long = longName(text);
    if (SUDO_VALUE_OPTIONS.has(text)) {
      at += 2;
      continue;
    }
    if (long !== undefined && SUDO_VALUE_OPTIONS.has(long)) {
      at++;
      continue;
    }
    at++;
  }
  return [...words.slice(at)];
}

function stripXargs(words: readonly Word[]): Word[] {
  let at = 1;
  while (at < words.length) {
    const text = words[at]?.text ?? "";
    if (text === "--") {
      at++;
      break;
    }
    if (!text.startsWith("-") || text === "-") break;
    if (text === "-I") {
      at += 2;
      continue;
    }
    if (text === "-i") {
      // GNU xargs takes an optional replacement only attached (`-iq`); a
      // spaced word is the command, just as in the shared write-fence splitter.
      at++;
      continue;
    }
    const long = longName(text);
    if (XARGS_VALUE_OPTIONS.has(text)) {
      at += 2;
      continue;
    }
    if (
      (long !== undefined && XARGS_VALUE_OPTIONS.has(long)) ||
      attachedValue(text, XARGS_VALUE_OPTIONS)
    ) {
      at++;
      continue;
    }
    at++;
  }
  return [...words.slice(at)];
}

/** Strip wrappers without losing the auth command behind their options. */
export function stripAuthPrefix(words: readonly Word[]): AuthPrefix {
  let rest = [...words];
  let payload = false;
  for (;;) {
    const head = rest[0];
    if (head === undefined) return { words: rest, payload };
    if (ASSIGNMENT.test(head.text) || (KEYWORDS.has(head.text) && head.text !== "time")) {
      rest = rest.slice(1);
      continue;
    }
    const name = commandName(head.text);
    if (name === "time") {
      payload = true;
      rest = stripTime(rest);
      continue;
    }
    if (name === "watch") {
      payload = true;
      rest = stripWatch(rest);
      continue;
    }
    if (name === "xargs") {
      rest = stripXargs(rest);
      continue;
    }
    if (name === "sudo") {
      rest = stripSudo(rest);
      continue;
    }
    if (!isWrapper(name)) return { words: rest, payload };
    rest = rest.slice(1 + wrapperArgCount(name, rest.slice(1), []));
  }
}

export interface ParallelCommand {
  words: Word[];
  unresolved: boolean;
}

/** Remove GNU parallel options before judging its actual command position. */
export function parallelCommand(words: readonly Word[]): ParallelCommand {
  let at = 1;
  while (at < words.length) {
    const text = words[at]?.text ?? "";
    if (text === "--") {
      at++;
      break;
    }
    if (!text.startsWith("-") || text === "-") break;
    const long = longName(text);
    if (PARALLEL_VALUE_OPTIONS.has(text)) {
      if (at + 1 >= words.length) return { words: [], unresolved: true };
      at += 2;
      continue;
    }
    if (long !== undefined && PARALLEL_VALUE_OPTIONS.has(long)) {
      at++;
      continue;
    }
    if (attachedValue(text, PARALLEL_VALUE_OPTIONS)) {
      at++;
      continue;
    }
    if (PARALLEL_BOOLEAN_OPTIONS.has(text)) {
      at++;
      continue;
    }
    const unreadable = words.some(
      (item) => item.dyn || item.glob === true || item.text.includes("claude"),
    );
    return { words: [], unresolved: unreadable };
  }
  return { words: [...words.slice(at)], unresolved: false };
}

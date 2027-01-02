/** Wrapper and directory handling for the child search reader. */

import type { Word } from "./write-fence-bash-lex.ts";
import {
  ASSIGNMENT,
  DURATION,
  KEYWORDS,
  VALUE_OPTIONS,
  commandName,
  isWrapper,
  wrapperArgCount,
} from "./write-fence-bash-split.ts";

export interface SearchWords {
  words: Word[];
  chdir: Word[];
  /** An option whose arity is not known; callers fail closed when a search is present. */
  unresolved: boolean;
}

const BOOLEAN_OPTIONS: Record<string, ReadonlySet<string>> = {
  env: new Set(["-i", "--ignore-environment", "-0", "--null", "-v", "--debug"]),
  sudo: new Set(["-n", "--non-interactive", "-E", "--preserve-env", "-H", "--set-home"]),
  timeout: new Set(["--foreground"]),
  gtimeout: new Set(["--foreground"]),
  strace: new Set([
    "-f",
    "-F",
    "-c",
    "-C",
    "-q",
    "-Q",
    "-D",
    "-T",
    "-t",
    "-tt",
    "-ttt",
    "-xx",
    "-X",
  ]),
  watch: new Set(["-d", "--differences", "-b", "--beep", "-t", "--no-title", "-x", "--exact"]),
};

function chdirOption(name: string, option: string): boolean {
  if (name === "env") return option === "-C" || option === "--chdir";
  if (name === "sudo" || name === "doas") {
    return option === "-C" || option === "--chdir" || option === "-D" || option === "--chdir";
  }
  if (name === "unshare" || name === "nsenter") return option === "-w" || option === "--wd";
  return false;
}

function attachedChdir(name: string, option: string, value: string): Word | undefined {
  return chdirOption(name, option) ? { text: value, dyn: false } : undefined;
}

function valueOptions(name: string): string[] {
  const out = [...(VALUE_OPTIONS[name] ?? [])];
  if (name === "env") out.push("-C", "--chdir");
  if (name === "sudo" || name === "doas") out.push("-C", "--chdir", "-D");
  return out;
}

/** Read the command behind wrappers without relying on their incomplete option tables. */
export function ownedSearchWords(rawWords: Word[]): SearchWords {
  let index = 0;
  const chdir: Word[] = [];
  let unresolved = false;
  while (index < rawWords.length) {
    const word = rawWords[index];
    if (word === undefined) break;
    if (word.text === "time" && rawWords[index + 1]?.text === "-p") {
      index += 2;
      continue;
    }
    if (ASSIGNMENT.test(word.text) || KEYWORDS.has(word.text)) {
      index++;
      continue;
    }
    const name = commandName(word.text);
    if (!isWrapper(name)) break;
    index++;
    if (name === "xargs") {
      index += wrapperArgCount(name, rawWords.slice(index), chdir);
      continue;
    }
    while (index < rawWords.length) {
      const optionWord = rawWords[index];
      if (optionWord === undefined) break;
      const text = optionWord.text;
      if (text === "--") {
        index++;
        break;
      }
      if (name === "env" && ASSIGNMENT.test(text)) {
        index++;
        continue;
      }
      if (!text.startsWith("-") || text === "-") break;
      if (name === "env" && /^(?:-S|--split-string=?)/.test(text)) {
        return { words: [], chdir, unresolved };
      }
      const equal = text.indexOf("=");
      const option = equal < 0 ? text : text.slice(0, equal);
      const attached = equal < 0 ? undefined : text.slice(equal + 1);
      if (name === "watch" && (option === "-q" || option === "--equexit")) {
        const next = rawWords[index + 1];
        index += next !== undefined && attached === undefined && DURATION.test(next.text) ? 2 : 1;
        continue;
      }
      const valued = valueOptions(name);
      if (valued.includes(option)) {
        const value: Word | undefined =
          attached === undefined ? rawWords[index + 1] : { text: attached, dyn: optionWord.dyn };
        if (value === undefined) unresolved = true;
        else {
          const directory = attachedChdir(name, option, value.text);
          if (directory !== undefined) chdir.push({ ...directory, dyn: value.dyn });
        }
        index += attached === undefined ? 2 : 1;
        continue;
      }
      const short = valued.find(
        (candidate) => candidate.length === 2 && text.length > 2 && text.startsWith(candidate),
      );
      if (short !== undefined) {
        const directory = attachedChdir(name, short, text.slice(2));
        if (directory !== undefined) chdir.push({ ...directory, dyn: optionWord.dyn });
        index++;
        continue;
      }
      if (!(BOOLEAN_OPTIONS[name] ?? new Set<string>()).has(text)) unresolved = true;
      index++;
    }
    if (name === "timeout" || name === "gtimeout") {
      if (DURATION.test(rawWords[index]?.text ?? "")) index++;
    }
    if (name === "chroot") {
      // A new root changes the meaning of every relative search path.
      unresolved = true;
      if (rawWords[index] !== undefined && !rawWords[index]?.text.startsWith("-")) index++;
    }
  }
  return { words: rawWords.slice(index), chdir, unresolved };
}

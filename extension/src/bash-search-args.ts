/** Argument shapes for the commands read by bash-search.ts. */

import type { Word } from "./write-fence-bash-lex.ts";

/** The options which consume a separate argument for each search command. */
const VALUE_OPTIONS: Record<string, ReadonlySet<string>> = {
  grep: new Set([
    "-e",
    "-f",
    "-m",
    "-A",
    "-B",
    "-C",
    "-D",
    "-d",
    "--regexp",
    "--file",
    "--max-count",
    "--after-context",
    "--before-context",
    "--context",
    "--directories",
    "--devices",
    "--binary-files",
    "--include",
    "--exclude",
    "--exclude-dir",
    "--label",
  ]),
  rg: new Set([
    "-e",
    "-f",
    "-m",
    "-A",
    "-B",
    "-C",
    "-g",
    "-t",
    "-T",
    "-j",
    "-M",
    "--regexp",
    "--file",
    "--max-count",
    "--after-context",
    "--before-context",
    "--context",
    "--glob",
    "--type",
    "--type-not",
    "--threads",
    "--max-columns",
    "--max-filesize",
    "--ignore-file",
  ]),
  ag: new Set(["-e", "-f", "-m", "-A", "-B", "-C", "-G", "--file-search-parser"]),
  ack: new Set(["-e", "-f", "-m", "-A", "-B", "-C", "-G", "--sort"]),
  sift: new Set(["-e", "-f", "-m", "-A", "-B", "-C"]),
  tree: new Set(["-L", "-P", "-I", "--match", "--charset", "--timefmt"]),
  du: new Set([
    "-d",
    "--max-depth",
    "--exclude",
    "--exclude-from",
    "--block-size",
    "-B",
    "--time",
    "--threshold",
  ]),
  ls: new Set([
    "-I",
    "--hide",
    "--ignore",
    "--time-style",
    "--sort",
    "--format",
    "--quoting-style",
    "--block-size",
  ]),
};

const SHORT_VALUE: Record<string, string> = {
  grep: "efmABCDd",
  rg: "efmABCgtTjM",
  ag: "efmABC G",
  ack: "efmABC G",
  sift: "efmABC",
  tree: "LPI",
  du: "dB",
  ls: "I",
};

/** Whether an option is the long spelling which takes a separate value. */
function longValue(name: string, word: string): boolean {
  return [...(VALUE_OPTIONS[name] ?? [])].some(
    (option) => option.startsWith("--") && word === option,
  );
}

/** Whether a short option in a cluster takes its value from the next word. */
function shortValue(name: string, char: string): boolean {
  return (SHORT_VALUE[name] ?? "").includes(char);
}

/** The pattern options which mean the following non-option is a root, not a pattern. */
function patternOption(name: string, word: string): boolean {
  return (
    word === "-e" ||
    word === "-f" ||
    word === "--regexp" ||
    word === "--file" ||
    ((name === "grep" || name === "rg" || name === "ag" || name === "ack" || name === "sift") &&
      /^-([ef].*)$/.test(word))
  );
}

/** Parse the arguments of a grep/rg-like command into roots and recursion state. */
export function grepArgs(name: string, args: Word[]): { roots: Word[]; recursive: boolean } {
  const roots: Word[] = [];
  let options = true;
  let patternSeen = false;
  let files = false;
  let recursive = name !== "grep";
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === undefined) continue;
    const text = word.text;
    if (options && text === "--") {
      options = false;
      continue;
    }
    if (options && text.startsWith("-") && text !== "-") {
      if (name === "grep" && (text === "-r" || text === "-R" || text === "--recursive")) {
        recursive = true;
      }
      if (name === "grep" && /^-[^-]*[rR]/.test(text)) recursive = true;
      if (name !== "grep" && text === "--files") files = true;
      if (patternOption(name, text) || /^--(?:regexp|file)=/.test(text)) patternSeen = true;
      if (longValue(name, text)) {
        i++;
        continue;
      }
      if (text.startsWith("--")) continue;
      let consumed = false;
      for (let k = 1; k < text.length; k++) {
        const char = text[k] ?? "";
        if (name === "grep" && (char === "r" || char === "R")) recursive = true;
        if (patternOption(name, `-${char}`) || ((char === "e" || char === "f") && name !== "ls")) {
          patternSeen = true;
        }
        if (shortValue(name, char)) {
          if (k === text.length - 1) i++;
          consumed = true;
          break;
        }
      }
      if (consumed) continue;
      continue;
    }
    if (!patternSeen && !files) patternSeen = true;
    else roots.push(word);
  }
  return { roots, recursive };
}

/** Parse find's start paths; everything from its first expression word onward is expression. */
export function findArgs(args: Word[]): Word[] {
  const roots: Word[] = [];
  let i = 0;
  while (i < args.length) {
    const word = args[i];
    if (word === undefined) break;
    if (word.text === "-H" || word.text === "-L" || word.text === "-P") {
      i++;
      continue;
    }
    if (word.text === "-D" || word.text === "-O") {
      i += 2;
      continue;
    }
    if (/^-O\d/.test(word.text) || /^-D.+/.test(word.text)) {
      i++;
      continue;
    }
    break;
  }
  for (; i < args.length; i++) {
    const word = args[i];
    if (word === undefined) continue;
    if (word.text.startsWith("-") || word.text === "(" || word.text === "!") break;
    roots.push(word);
  }
  return roots;
}

/** Parse tree, du and ls -R, whose non-option words are roots. */
export function pathArgs(name: string, args: Word[]): Word[] {
  const roots: Word[] = [];
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === undefined) continue;
    const text = word.text;
    if (options && text === "--") {
      options = false;
      continue;
    }
    if (options && text.startsWith("-") && text !== "-") {
      if (longValue(name, text)) i++;
      else if (!text.startsWith("--")) {
        for (let k = 1; k < text.length; k++) {
          if (shortValue(name, text[k] ?? "")) {
            if (k === text.length - 1) i++;
            break;
          }
        }
      }
      continue;
    }
    roots.push(word);
  }
  return roots;
}

/** The recursive flag of ls, including a cluster such as -laR. */
export function recursiveLs(args: Word[]): boolean {
  return args.some(
    (word) => word.text === "--recursive" || (/^-[^-]/.test(word.text) && word.text.includes("R")),
  );
}

/** Extract one find -exec action, up to its semicolon or plus terminator. */
export function execAction(args: Word[], start: number): Word[] {
  const end = args.findIndex((word, i) => i >= start && (word.text === ";" || word.text === "+"));
  return args.slice(start, end < 0 ? undefined : end);
}

/** Argument shapes for the commands read by bash-search.ts. */

import { SHORT_FLAGS, SHORT_VALUE, resolveLong } from "./bash-search-options.ts";
import type { Word } from "./write-fence-bash-lex.ts";

/** The result of reading a command's arguments. `parsed:false` means fail closed. */
export interface ParsedArgs {
  roots: Word[];
  parsed: boolean;
  recursive: boolean;
  followsSymlinks: boolean;
}

function isPatternOption(name: string, option: string): boolean {
  return (
    option === "-e" ||
    option === "-f" ||
    option === "--regexp" ||
    option === "--file" ||
    ((name === "grep" || name === "rg" || name === "ag" || name === "ack" || name === "sift") &&
      /^-([ef].*)$/.test(option))
  );
}

function emptyArgs(recursive = true): ParsedArgs {
  return { roots: [], parsed: true, recursive, followsSymlinks: false };
}

/** Parse the arguments of a grep/rg-like command into roots and recursion state. */
export function grepArgs(name: string, args: Word[]): ParsedArgs {
  const out = emptyArgs(name !== "grep");
  let options = true;
  let patternSeen = false;
  let files = false;
  const pending: Word[] = [];
  const flushPending = (): void => {
    out.roots.push(...pending);
    pending.length = 0;
  };
  const patternOption = (): void => {
    if (files) out.parsed = false;
    // With -e/-f every earlier operand is a path, not the pattern.
    if (!patternSeen) flushPending();
    patternSeen = true;
  };
  const filesOption = (): void => {
    if (patternSeen) out.parsed = false;
    // --files has no pattern operand, including when it follows the path.
    if (!files) flushPending();
    files = true;
  };
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === undefined) continue;
    const text = word.text;
    if (options && text === "--") {
      options = false;
      continue;
    }
    if (options && text.startsWith("-") && text !== "-") {
      if (text.startsWith("--")) {
        const resolved = resolveLong(name, text);
        if (resolved === undefined) {
          out.parsed = false;
          continue;
        }
        if (name === "grep" && resolved.option === "--recursive") out.recursive = true;
        if (resolved.option === "--follow") out.followsSymlinks = true;
        if (name !== "grep" && resolved.option === "--files") filesOption();
        if (isPatternOption(name, resolved.option)) patternOption();
        if (resolved.kind === "none" && resolved.attached !== undefined) out.parsed = false;
        if (resolved.kind === "required" && resolved.attached === undefined) {
          if (i + 1 >= args.length) out.parsed = false;
          else i++;
        }
        continue;
      }
      let consumed = false;
      for (let k = 1; k < text.length; k++) {
        const char = text[k] ?? "";
        if (name === "grep" && (char === "r" || char === "R")) {
          out.recursive = true;
          if (char === "R") out.followsSymlinks = true;
        }
        if (name !== "grep" && char === "L") out.followsSymlinks = true;
        if (isPatternOption(name, `-${char}`)) patternOption();
        if ((SHORT_VALUE[name] ?? "").includes(char)) {
          if (k === text.length - 1) {
            if (i + 1 >= args.length) out.parsed = false;
            else i++;
          }
          consumed = true;
          break;
        }
        if (!(SHORT_FLAGS[name] ?? "").includes(char)) out.parsed = false;
      }
      if (consumed) continue;
      continue;
    }
    if (files || patternSeen) out.roots.push(word);
    else pending.push(word);
  }
  if (!files && !patternSeen && pending.length > 0) {
    pending.shift();
    out.roots.push(...pending);
  }
  return out;
}

/** Parse find's start paths and its symlink-following mode. */
export function findArgs(args: Word[]): ParsedArgs {
  const out = emptyArgs();
  if (args.some((word) => /^(?:-files0-from|--files0-from)(?:=|$)/.test(word.text))) {
    out.parsed = false;
    return out;
  }
  let i = 0;
  while (i < args.length) {
    const word = args[i];
    if (word === undefined) break;
    if (word.text === "-H" || word.text === "-L" || word.text === "-P") {
      if (word.text !== "-P") out.followsSymlinks = true;
      i++;
      continue;
    }
    if (word.text === "-D" || word.text === "-O") {
      if (i + 1 >= args.length) out.parsed = false;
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
    out.roots.push(word);
  }
  return out;
}

/** Parse tree, du and ls, whose non-option words are roots. */
export function pathArgs(name: string, args: Word[]): ParsedArgs {
  const out = emptyArgs(name !== "ls");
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
      if (text.startsWith("--")) {
        const resolved = resolveLong(name, text);
        if (resolved === undefined) {
          out.parsed = false;
          continue;
        }
        if (name === "ls" && resolved.option === "--recursive") out.recursive = true;
        if (
          (name === "ls" || name === "du" || name === "tree") &&
          (resolved.option === "--dereference" ||
            resolved.option === "--dereference-args" ||
            resolved.option === "--follow")
        ) {
          out.followsSymlinks = true;
        }
        if (resolved.kind === "none" && resolved.attached !== undefined) out.parsed = false;
        if (resolved.kind === "required" && resolved.attached === undefined) {
          if (i + 1 >= args.length) out.parsed = false;
          else i++;
        }
        continue;
      }
      for (let k = 1; k < text.length; k++) {
        const char = text[k] ?? "";
        if (name === "ls" && char === "R") out.recursive = true;
        if (
          ((name === "ls" || name === "du") && (char === "L" || char === "H")) ||
          (name === "tree" && char === "l")
        ) {
          out.followsSymlinks = true;
        }
        if ((SHORT_VALUE[name] ?? "").includes(char)) {
          if (k === text.length - 1) {
            if (i + 1 >= args.length) out.parsed = false;
            else i++;
          }
          break;
        }
        if (!(SHORT_FLAGS[name] ?? "").includes(char)) out.parsed = false;
      }
      continue;
    }
    out.roots.push(word);
  }
  return out;
}

/** The recursive flag of ls, including a cluster such as -laR. */
export function recursiveLs(args: Word[]): boolean {
  return args.some(
    (word) =>
      word.text === "--recursive" ||
      word.text === "--rec" ||
      (/^-[^-]/.test(word.text) && word.text.includes("R")),
  );
}

/** Extract one find -exec action. A quoted terminator is data, not a terminator. */
export function execAction(args: Word[], start: number): Word[] {
  const semicolon = args.findIndex((word, i) => i >= start && word.text === ";" && !word.quoted);
  if (semicolon >= 0) return args.slice(start, semicolon);
  const plus = args.findIndex(
    (word, i) => i >= start && word.text === "+" && !word.quoted && i === args.length - 1,
  );
  return args.slice(start, plus < 0 ? undefined : plus);
}

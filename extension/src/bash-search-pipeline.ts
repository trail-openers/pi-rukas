/** Pipeline input tracking for xargs searches. */

import path from "node:path";
import type { SearchRead } from "./bash-search.ts";
import type { Word } from "./write-fence-bash-lex.ts";
import { operands } from "./write-fence-bash-split.ts";

export interface PipelineInput {
  roots: Word[];
  unknown: boolean;
}

export interface PipelineStep {
  name: string;
  args: Word[];
  dir: string | undefined;
  read?: SearchRead;
}

function absoluteRoots(words: Word[], dir: string | undefined): Word[] {
  return words.map((word) => {
    if (word.dyn || word.glob || word.brace || dir === undefined) return { ...word, dyn: true };
    if (path.isAbsolute(word.text)) return { ...word };
    const absolute = dir.endsWith(path.sep) ? dir + word.text : `${dir}${path.sep}${word.text}`;
    return { ...word, text: absolute };
  });
}

/** `src/*.ts` prints names below `src`. A `..` after the glob could lead anywhere, so that word stays. */
function aboveGlob(word: Word): Word {
  const at = word.glob ? word.text.search(/[*?[]/) : -1;
  if (at < 0 || word.text.slice(at).split(path.sep).includes("..")) return word;
  const above = word.text.slice(0, word.text.lastIndexOf(path.sep, at) + 1);
  return { ...word, text: above === "" ? "." : above, glob: false };
}

export function emptyPipeline(): PipelineInput {
  return { roots: [], unknown: false };
}

/**
 * Filters that pass on whole lines of their stdin, by the arguments they may have.
 * Anything that cuts a line (`head -c`, `grep -o`) or reads a file could make a new path.
 */
const FILTERS: Record<string, RegExp> = {
  cat: /^$/,
  sort: /^(-[urnVfbg]+ ?)*$/,
  uniq: /^(-[cdu]+ ?)*$/,
  head: /^(-n ?\d+|-\d+)?$/,
  tail: /^(-n ?\d+|-\d+)?$/,
};
const GREP_FILTER = /^-[vEFPGiwxn]+$/;

/** Commands that print names from the directory they run in, by the options they may have. */
const LISTS: Array<{ command: RegExp; option: RegExp }> = [
  { command: /^ls( |$)/, option: /^-[1aAtrSRd]+$/ },
  { command: /^git ls-files( |$)/, option: /^(-[mocz]+|--|--exclude-standard|--others|--cached)$/ },
  { command: /^git diff .*--name-only( |$)/, option: /^(--name-only|--|--cached|--staged|-z)$/ },
  { command: /^git grep -[a-zA-Z]*l/, option: /^(-[lEFPGiwnz]+|--)$/ },
];

/**
 * True when an option makes a search print file names instead of the lines it found.
 * An `l` that is another option's value (`-el`, `-e -l`) or follows `--` is no such option.
 */
function printsNames(step: PipelineStep): boolean {
  const names = step.name === "grep" ? /^-[^-efmABCDd]*[lL]/ : /^-[^-efmABCgtTjMrdG]*l/;
  const plain = /^(-[a-zA-Z]*[a-zA-Z](?<![efmABCDdgtTjMG])|--[a-z-]+=.*|[^-].*)$/;
  const end = step.args.findIndex((word) => word.text === "--");
  const options = end < 0 ? step.args : step.args.slice(0, end);
  return options.some((word, i) => {
    const before = options[i - 1]?.text;
    if (before !== undefined && !plain.test(before)) return false;
    return names.test(word.text) || /^--files(-with-matches|-without-match)?$/.test(word.text);
  });
}

function listsOwnFiles(step: PipelineStep): boolean {
  const line = [step.name, ...step.args.map((word) => word.text)].join(" ");
  const options = step.args.filter((word) => word.text.startsWith("-"));
  return LISTS.some(
    (list) => list.command.test(line) && options.every((word) => list.option.test(word.text)),
  );
}

/** A grep with a pattern and no file reads its stdin. */
function filtersStdin(step: PipelineStep): boolean {
  if (step.args.some((word) => word.dyn)) return false;
  const filter = Object.hasOwn(FILTERS, step.name) ? FILTERS[step.name] : undefined;
  if (filter !== undefined) return filter.test(step.args.map((word) => word.text).join(" "));
  if (step.name !== "grep" || operands(step.args).length !== 1) return false;
  return step.args.every((word) => !word.text.startsWith("-") || GREP_FILTER.test(word.text));
}

/** Replace or preserve the paths a pipeline can append through xargs. */
export function updatePipeline(input: PipelineInput, step: PipelineStep): void {
  const here: Word = { text: ".", dyn: false };
  const search = step.read?.calls.find((call) => call.name === step.name);
  if (step.name === "find") {
    input.roots = absoluteRoots(search?.roots.length ? search.roots : [here], step.dir);
    input.unknown = false;
    return;
  }
  if (filtersStdin(step)) return;
  if (search !== undefined && printsNames(step) && !search.roots.some((w) => w.text === "-")) {
    if (search.roots.length > 0) {
      input.roots = absoluteRoots(search.roots.map(aboveGlob), step.dir);
      input.unknown = false;
      return;
    }
    // With no root it searches its own directory or, for rg in a pipe, its stdin.
    if (search.recursive) {
      input.roots = [...input.roots, ...absoluteRoots([here], step.dir)];
      return;
    }
  }
  if (listsOwnFiles(step)) {
    // The names it prints are read from its own directory, unless an operand leads elsewhere.
    const elsewhere = operands(step.args).filter(
      (word) =>
        word.dyn ||
        path.isAbsolute(word.text) ||
        word.text.startsWith("~") ||
        word.text.split(path.sep).includes(".."),
    );
    input.roots = absoluteRoots([here, ...elsewhere], step.dir);
    input.unknown = false;
    return;
  }
  if (step.name === "echo") {
    input.roots = absoluteRoots(operands(step.args), step.dir);
    input.unknown = false;
    return;
  }
  input.roots = [];
  input.unknown = true;
}

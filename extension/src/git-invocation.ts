/** Git invocation word splitting shared by the config and protected-checkout guards. */

import type { Word } from "./write-fence-bash-lex.ts";

/**
 * Globals whose value is the next word, or sits after `=` in this one.
 *
 * `--exec-path[=<path>]` is spelled with an OPTIONAL value in git's synopsis, so it
 * gets its own arm in `gitGlobalOptionSpan` rather than a place here: with `=` it
 * carries its path and spans one word, and bare it consumes no word of its own (git
 * prints the exec dir, exits 0 and runs no subcommand). Listing it as value-taking
 * made the bare form swallow the verb and report the config write behind it as a
 * read.
 */
export const VALUE_TAKING_GLOBAL = [
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
];

/** A `git` invocation found inside a command, with the directories that locate it. */
export interface GitCallFound {
  /**
   * The words after `git`, verbatim, with each `-C <dir>` ALSO collected into
   * `chdir`. A git global is kept in `args` rather than removed: the classifier's
   * span counts words by position, and a word dropped here shifted every later
   * global one place left, so `git -C d -c k=v config …` read `-c`'s "value" as the
   * verb and called a config write a read. Both readers therefore see the same
   * words, and neither has to guess what the other removed.
   */
  args: Word[];
  /** Each `-C <dir>` the command applied, in order — the last one wins, as it does in git. */
  chdir: Word[];
  /**
   * Environment variables the command word itself assigned (`GIT_DIR=… git …`,
   * and the `env GIT_DIR=… git …` spelling), read off the RAW words before the
   * shared prefix strip took them — see `git-config-command-env.ts`. A repeated
   * assignment keeps its last value, as the shell's does. Without these the
   * resolver reads nothing, falls back to the call's own directory, and reports a
   * write aimed at the checkout from a scratch directory as a scratch write.
   */
  env: Record<string, Word>;
  /** True when any word involved is a run-time expansion the caller cannot resolve. */
  dyn: boolean;
  /** True when the command did not lex at all: the caller refuses it without inspecting it. */
  unlexable: boolean;
}

/** Whether a git global option consumes the word after it. */
function globalTakesValue(word: string): boolean {
  if (word.includes("=")) return false;
  return VALUE_TAKING_GLOBAL.includes(word);
}

/**
 * The `git` invocation one stripped word list carries.
 *
 * Words before the first option or operand that are environment assignments
 * (`GIT_DIR=… git config …`) belong to the command rather than to git's argument
 * parser, so they are recorded for the resolver and kept out of the argument list.
 * The command-WORD assignments (`GIT_DIR=… git …`, before the strip ran) are seeded
 * in by the caller, and an assignment typed after the command word overrides one
 * read before it — the shell's own last-wins rule, and the reason a later
 * `GIT_DIR=` cannot re-open a target the earlier one settled.
 * Each `-C <dir>` is collected in order — git applies them one after another, so the
 * last wins — and BOTH its words leave the arguments, where they would otherwise read
 * as the subcommand.
 *
 * Two rules the classifier's span depends on, both learned red:
 *
 * - A git global leaves in git's PAIR. Dropping `-C` but keeping its value (or the
 *   reverse) shifted every later global one place left, so
 *   `git -C d -c k=v config …` read `-c`'s "value" as the verb and called a config
 *   write a read.
 * - An assignment-looking word that is a global's VALUE is not an environment
 *   assignment. `git -c k=v config …` is a config write, but `k=v` recorded as
 *   `env["k"]` also left the list, and the same slide made the verb look like `-c`'s
 *   value. Git sends a word to the environment only while it is still consuming
 *   prefix, which means before the first option; from the first option on, a word is
 *   an operand or a global's value. So an assignment is read as an assignment only
 *   before the first option, and a value-taking global always carries its value with
 *   it. Observed red on the `-c k=v` rows, for both single and `-C`-prefixed spellings.
 */
export function gitInvocation(args: Word[], assigned: Record<string, Word> = {}): GitCallFound {
  const rest: Word[] = [];
  const dirs: Word[] = [];
  const env: Record<string, Word> = { ...assigned };
  let seenOptionOrOperand = false;
  let globalOptions = true;
  // True when the previous word was a global that takes a value, so this word is
  // that value and git consumes it as part of the global.
  let expectingValue = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === undefined) break;
    if (!seenOptionOrOperand && !expectingValue) {
      const assign = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(a.text);
      if (assign?.[1] !== undefined && assign[2] !== undefined) {
        env[assign[1]] = { text: assign[2], dyn: a.dyn };
        continue;
      }
    }
    if (expectingValue) {
      rest.push(a);
      expectingValue = false;
      continue;
    }
    if (globalOptions && a.text === "--") {
      seenOptionOrOperand = true;
      globalOptions = false;
      rest.push(a);
      continue;
    }
    if (globalOptions && a.text === "-C") {
      const dir = args[k + 1];
      if (dir !== undefined) dirs.push(dir);
      seenOptionOrOperand = true;
      k++;
      continue;
    }
    if (globalOptions && a.text.startsWith("-C") && a.text.length > 2 && !a.text.startsWith("--")) {
      dirs.push({ text: a.text.slice(2), dyn: a.dyn });
      seenOptionOrOperand = true;
      continue;
    }
    if (globalOptions && a.text.startsWith("-") && a.text !== "-") {
      seenOptionOrOperand = true;
      rest.push(a);
      expectingValue = globalTakesValue(a.text);
      continue;
    }
    seenOptionOrOperand = true;
    globalOptions = false;
    rest.push(a);
  }
  return { args: rest, chdir: dirs, env, dyn: args.some((w) => w.dyn), unlexable: false };
}

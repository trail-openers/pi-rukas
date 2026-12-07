/**
 * git-config-env-split — the `env -S` / `env --split-string` payload of a simple
 * command (#2880).
 *
 * `env -S <string>` re-splits its operand on whitespace and execs the words it gets,
 * so `env -S 'GIT_DIR=<checkout>/.git git config user.name x'` IS a shared-config
 * write. A word-scanner that treats the flag as an option taking a value walks past
 * the operand and sees no git at all: the write runs, unchecked. The payload is
 * therefore a command line, and the caller asks about it as one — see
 * {@link splitStringCommand} for what the caller receives and why.
 *
 * The scan stops at the FIRST payload it meets. `env` execs one program: words after
 * the payload are operands of the payload's own command, never commands of their own,
 * and a scan that read them as further options of `env` would be reading words `env`
 * already re-tokenised.
 */

import type { Word } from "./write-fence-bash-lex.ts";

/**
 * A short option cluster that carries `S`, the `--split-string` flag: `-S`, `-iS`,
 * `-0S`, in any order among the other letters — the reading env's own getopt gives a
 * cluster, and the same shape `ENV_SPLIT` in `bash-destructive-write.ts` uses.
 */
const ENV_SPLIT_SHORT = /^-[A-Za-z]*S[A-Za-z]*$/;

/** The long option, bare (`--split-string STRING`) or with its value after `=`. */
const ENV_SPLIT_LONG = /^--split-string(?:=.*)?$/;

/** A payload that opens with something the shell was asked to expand is not a literal command line. */
const DYNAMIC_START = /^["'$`\\|&<>(){}\[\s]/;

/** A word env reads as its OWN assignment (`GIT_DIR=x`) rather than a split string. */
const ASSIGNMENT_SHAPE = /^[A-Za-z_][A-Za-z0-9_]*=[^\s]*$/;

/** What {@link splitStringCommand} found: the payload to judge, and the words behind it. */
export interface EnvSplitCommand {
  /** The payload — a command line as its own text. */
  payload: string;
  /** The words after the payload, which are operands of the payload's command. */
  tail: readonly Word[];
}

/**
 * The command line an `env` split-string flag carries in these words, or `undefined`
 * when they carry none.
 *
 * The payload is what the flag carries — after `=` in the long spelling, after the
 * letters in the short one — or the NEXT word when the flag stands bare. Three shapes
 * are no payload:
 *
 * - an EMPTY payload (`env -S ''`) execs nothing, so there is no command to judge;
 * - a payload opening with `$`, a backtick, a quote or a metacharacter is text the
 *   shell had been asked to expand, so the words env would exec are not settled by
 *   this scan — and lexing such a payload would produce a call whose `git` word is the
 *   literal `$HOME`, judged against a repository nobody typed;
 * - an `=` payload shaped like an assignment (`--split-string=GIT_DIR=x`) is a word
 *   env reads as an assignment of its OWN, never as a split string, so it execs no
 *   command line.
 *
 * A payload the lexer cannot read yields `undefined` here and nothing at all from the
 * caller: the payload env execs then is made of `*` and `$IFS`, and words built from
 * them are file names, not a command this guard can name.
 */
export function splitStringCommand(words: readonly Word[]): EnvSplitCommand | undefined {
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (w === undefined) break;
    if (!w.text.startsWith("-")) continue;
    if (ENV_SPLIT_LONG.test(w.text)) {
      const value = w.text.slice("--split-string".length + 1);
      if (w.text.includes("=")) {
        if (isPayload(value)) return { payload: value, tail: words.slice(k + 1) };
        continue;
      }
      // The bare flag takes its payload from the next word.
      const next = words[k + 1];
      if (next !== undefined && isPayload(next.text)) {
        return { payload: next.text, tail: words.slice(k + 2) };
      }
      continue;
    }
    if (!ENV_SPLIT_SHORT.test(w.text)) continue;
    const inline = /S(.*)$/.exec(w.text)?.[1] ?? "";
    if (inline === "") {
      // The bare flag takes its payload from the next word.
      const next = words[k + 1];
      if (next !== undefined && isPayload(next.text)) {
        return { payload: next.text, tail: words.slice(k + 2) };
      }
      continue;
    }
    if (isPayload(inline)) return { payload: inline, tail: words.slice(k + 1) };
  }
  return undefined;
}

/** Whether this text is a command line env would exec, rather than nothing or an expansion. */
function isPayload(value: string): boolean {
  return value !== "" && !DYNAMIC_START.test(value) && !ASSIGNMENT_SHAPE.test(value);
}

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
 * already re-tokenised. The same scan serves the spaced spelling (`env -S 'git …'`) and
 * the glued one (`env -S'git …'`), so `env -sS 'git config …'` — which env really does
 * exec, its `-s` being the system-wide config flag — is judged as the write it is.
 *
 * ## The glued spelling, and the arm that fails closed
 *
 * The shared lexer consumes the quotes, so `env -S'git config user.name x'` arrives as
 * ONE word, `-Sgit config user.name x` — letters, then `S`, then a payload carrying its
 * own spaces. That word is the same flag with its operand written inline: the letters
 * before the `S` are env's own options (`-i`, `-0`, `-n` — none of them the start of an
 * operand), and everything after it is the payload, minus ONE matching pair of quotes
 * when the child typed one. It is judged exactly as the spaced spelling is, so a
 * `GIT_DIR=` or `-C` inside it counts, a nested `env -S` recurses, and a chain leg
 * inside it is judged leg by leg.
 *
 * A payload the scan CANNOT read — empty, or one opening on a `$`/quote the shell was
 * asked to substitute — is a different matter from no payload at all. `SPLIT_FLAG_SHAPE`
 * still says the word is a split-string flag, and when that word also names `git` the
 * call is reported unreadable (`{@link splitFlagCarryingGit}`) and the caller refuses
 * it. A flag this module knows can exec a command line, in a spelling it cannot read,
 * then costs a blocked call rather than an ungated write into the shared config.
 */

import type { Word } from "./write-fence-bash-lex.ts";

/**
 * A short option cluster that carries `S`, the `--split-string` flag: `-S`, `-iS`,
 * `-0S`, in any order among the other letters — the reading env's own getopt gives a
 * cluster, and the same shape `ENV_SPLIT` in `bash-destructive-write.ts` uses.
 */
const ENV_SPLIT_SHORT = /^-[A-Za-z]*S[A-Za-z]*$/;

/**
 * The same flag with its operand GLUED to it, which is what the lexer hands over for
 * `env -S'git config user.name x'` once it consumed the quotes: the letters are env's
 * options, and the group after the `S` is the payload.
 */
const GLUED_PAYLOAD = /^-[A-Za-z0-9]*S(.+)$/s;

/**
 * Whether a word is a split-string flag at all, in any spelling and whether or not its
 * payload could be read — the question the fail-closed arm asks. The letters before the
 * `S` of a short cluster are env's own options and the letters after it are read as
 * options too, so the payload is what follows the FINAL `S` and is captured here.
 */
const SPLIT_FLAG_SHAPE = /^-[A-Za-z]*S(.*)$|^--split-string\b/;

/** A leading `NAME=`: env assigns such a word and never reads it as one of its options. */
const ASSIGNMENT_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** One matching pair of quotes around a whole word — what the child typed, not what env saw. */
const QUOTED_WHOLE = /^["'](.*)["']$/s;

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
 * What the scan could NOT read is not the same as what it read as nothing: the caller
 * asks {@link splitFlagCarryingGit} about those words and refuses the call. The bare
 * flag whose operand follows it is the one shape that is legitimately payload-less
 * (`{@link splitFlagBare}`), because env then re-splits the words the caller already
 * sees — a `git` among them is judged, and one after a flag env never execs (`-0S`,
 * `-Sn`) is not a write.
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
    if (!ENV_SPLIT_SHORT.test(w.text)) {
      // The glued spelling: the lexer consumed the quotes, so the flag and its operand
      // are one word. env reads the letters as its options and the text after the FINAL
      // `S` as the string to split, and a scan that only matched a WHOLE-cluster word
      // walked past the payload entirely — every write typed inside `env -S'git
      // config …'` ran unchecked. The quotes the child typed are stripped, then the
      // payload is judged as its own command line exactly as the spaced spelling is.
      const glued = GLUED_PAYLOAD.exec(w.text)?.[1];
      if (glued !== undefined) {
        const inner = QUOTED_WHOLE.exec(glued)?.[1] ?? glued;
        if (isPayload(inner)) return { payload: inner, tail: words.slice(k + 1) };
      }
      continue;
    }
    // The payload is everything after the final `S` of the cluster — including any
    // letters, since `env -sS 'git …'` really does exec its operand (`-s` is env's own
    // system-config flag). The cluster's LAST `S` is the flag, so the scan reads back
    // from the end rather than matching an empty character class for “everything”.
    const at = w.text.lastIndexOf("S");
    const inline = at < 0 ? "" : w.text.slice(at + 1);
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

/**
 * Whether these words carry a split-string flag whose text names `git`.
 *
 * The caller asks this only of an `env` call whose flag it could NOT turn into a
 * payload: env re-splits such a flag's operand and execs the words it gets, so an
 * unreadable payload is a command line the scanner failed on, not one that runs nothing,
 * and refusing it is the difference between a blocked call and an ungated write into the
 * shared config. Two shapes are excluded because env execs no command line there:
 *
 * - the bare flag whose operand follows it (`{@link splitFlagBare}`) — its words are
 *   visible, so the caller judges them rather than refusing them blind;
 * - a cluster whose payload is only more option letters (`-0S`, `-Sn`): `0` and `n` are
 *   env's own options, which is why the real `env -0S 'git config …'` prints the
 *   environment instead of writing it. The letters after the `S` are read as options
 *   too, so any other character there is the operand.
 *
 * A word env reads as its own assignment (`FOO=-Sgit`) is excluded as well: env never
 * reads it as an option, so it execs nothing.
 */
export function splitFlagCarryingGit(words: readonly Word[]): boolean {
  if (splitFlagBare(words) !== undefined) return false;
  return words.some((w) => {
    if (w === undefined || ASSIGNMENT_PREFIX.test(w.text)) return false;
    if (w.text.startsWith("--")) {
      return SPLIT_FLAG_SHAPE.test(w.text) && w.text.includes("git");
    }
    const afterS = /^-[A-Za-z0-9]*S(.+)$/s.exec(w.text)?.[1];
    return (
      afterS !== undefined &&
      afterS !== "" &&
      !/^[\w]*$/.test(afterS) && // only more option letters after the S: no operand at all
      afterS.includes("git")
    );
  });
}

/**
 * The words behind a split-string flag that stands BARE — with its operand in the next
 * word rather than glued to it — or `undefined` when no such flag is here.
 *
 * `env -S` / `env --split-string` take their string from the following word, so the
 * words after the flag ARE the payload and the caller judges them; that is the one arm
 * where a flag carrying no inline payload is not an unreadable one.
 */
export function splitFlagBare(words: readonly Word[]): readonly Word[] | undefined {
  for (const w of words) {
    if (w === undefined || ASSIGNMENT_PREFIX.test(w.text)) continue;
    if (w.text === "--split-string" || /^[A-Za-z0-9]*S$/.test(w.text.slice(1))) {
      const at = words.indexOf(w);
      return words.slice(at + 1);
    }
  }
  return undefined;
}

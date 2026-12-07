/**
 * git-config-env-split — the fail-closed rule for `env`'s split-string flag (#2880).
 *
 * `env -S <string>` / `env --split-string <string>` re-splits its operand on whitespace
 * and execs the words it gets, so `env -S GIT_DIR=<checkout>/.git git config user.name x`
 * IS a shared-config write. The flag has no one shape: spaced (`env -S '…'`), glued
 * (`env -S'…'`, which the shared lexer hands over as the single word `-Sgit config …`
 * once it consumed the quotes), bare-flag-with-assignment-word (`env -S GIT_DIR=… git
 * …`), long, abbreviated, and inside a cluster (`-iS`). Four rounds of this guard judged
 * the payload — extracting it, un-quoting it, lexing it, asking its legs — and each round
 * found another spelling whose payload the judge read as nothing: a spaced payload, a
 * glued payload, and then the bare flag whose next word is an assignment, where the judge
 * saw no command at all and env execs one. Judging the payload was the wrong abstraction.
 *
 * The rule is now structural and asks nothing of the payload's MEANING:
 *
 * - scan env's own options, stopping at the first word that is neither an option nor an
 *   `NAME=` assignment (that word is env's command, and anything after it is its argument —
 *   `env FOO=1 git status -S` and `git log -S foo` carry no env flag);
 * - a split-string flag in ANY spelling ends the scan — the spaced flag, an abbreviation
 *   of `--split-string` down to `--sp`, or a short cluster carrying `S` (`-S`, `-iS`,
 *   `-Sgit config …`);
 * - if the same simple command — the flag word itself, every word after it, and the
 *   flag's own operand text — mentions `git` as a word or as a substring of a word, the
 *   call is an unreadable git call and the caller refuses it;
 * - the word `git` can also be BUILT at run time (`G=git; env -S "$G config user.name x"`,
 *   `env -S "$(echo gi)t config …"`, `$'\x67it …'`, `env -S "$P"`), so the text carries no
 *   `git` for any scan to find. Measured with real `env` (uutils 0.10) and real `git`
 *   (2.53) in a throwaway repository, each of those forms execs the payload and writes
 *   `.git/config`. So a split-string flag plus ANY dynamic word after it — the operand and
 *   everything behind it — is the same unreadable git call, whatever that word expands to.
 * - a dynamic word in env's OPTION prefix (`env $F "$P"`, `env "$@"`) is treated as a
 *   possible split flag, since the flag itself is then unreadable: the call is refused when
 *   the rest of it mentions `git` or is dynamic.
 *
 * An `env -S` whose command is fully literal and mentions no `git` stays allowed
 * (`env -S 'echo hello'`), and so does any `env` call without a split-string flag: the
 * non-`-S` command-word assignment arm (`env GIT_DIR=… git config …`) is still resolved
 * normally, by `commandEnvAssignments` in `git-config-command-env.ts`.
 *
 * ## The accepted cost
 *
 * The rule reads words, not meaning, so it refuses a call that writes nothing. A read
 * through the flag — `env -S'git config --get user.name'` — is refused; so is a write
 * aimed at a verified repository outside the checkout (`env -S GIT_DIR=<outside>/.git
 * git config …`), because a word-scan cannot tell which repository an assignment names;
 * and so is a split-string call whose operand is merely dynamic while harmless
 * (`env -S "echo $HOME"`), because a word built at run time is a word this scan cannot
 * read into, and reading into it is the judgement this guard stopped making. `env -S`
 * exists for shebang lines and no agent here needs it, so the cost of the over-refusal is
 * one re-typed command — `git` directly, or the spaced non-`-S` spelling the resolver does
 * judge. The guard never pays the other price: a spelling it read as nothing while env
 * wrote `.git/config`.
 */

import type { Word } from "./write-fence-bash-lex.ts";
import { commandName } from "./write-fence-bash-split.ts";

/**
 * An abbreviation of `--split-string` that env accepts: a `--` prefix of the long name
 * carrying at least `--sp`. A word past the real name (`--splitx`) is not a prefix of it,
 * and env rejects the word rather than splitting anything.
 */
const SPLIT_LONG = /^--s(p(?:l(?:i(?:t(?:-(?:s(?:t(?:r(?:i(?:n(?:g)?)?)?)?)?)?)?)?)?)?)?$/;

/**
 * A short cluster carrying `S` — the flag in any of its glued spellings: `-S`, `-iS`,
 * `-SVALUE`, `-iSVALUE`, `-0S`, `-Sn`, and the one word the lexer produces for
 * `env -S'git config x'`. An option word beginning with any letter before `S` other than
 * `S` itself — `-s`, `-v`, `-i`, `-0`, `-n` — is env's own flag and mentions no operand.
 */
const SPLIT_CLUSTER = /^-[A-Za-z0-9]*S/;

/** The operand the long flag carries on its own letters. */
const LONG_INLINE = /^--split-string=(.*)$/s;

/**
 * Whether one word of env's option prefix is a split-string flag in some spelling.
 *
 * The word's TEXT is the whole question: an option word beginning with a capital `S`
 * carries everything after that `S` as the string env will split, and an abbreviation of
 * the long name takes its operand from the next word or after its own `=`.
 */
function splitFlagWord(text: string): boolean {
  // A run-time value cannot be read as a cluster, so a word carrying one is never called
  // the flag (env's option walk already stopped there) — `env $F 'ls -l'` stays the plain
  // `ls` it runs. Its OPTION-WORD case is judged below, where the rest of the call is read.
  if (text.includes("$") || text.includes("`")) return false;
  return text.startsWith("--")
    ? SPLIT_LONG.test(text) || LONG_INLINE.test(text)
    : SPLIT_CLUSTER.test(text);
}

/** Whether a word names `git`, as a word or as a substring, in its own text or after `=`. */
function mentionsGitText(text: string): boolean {
  return text.includes("git") || LONG_INLINE.exec(text)?.[1]?.includes("git") === true;
}

/**
 * Whether one word is unreadable at scan time. `dyn` is the lexer's own run-time marker
 * (`$VAR`, `$(…)`, backticks, `~-`) and stays authoritative: a word the lexer cleared is
 * literal text and the bytes it consumed (`\$`, `\x67`) are not searched for in it — real
 * `env` refuses a `$HOME` inside a single-quoted split operand, so that word writes nothing.
 * A word the lexer left a backslash or an ANSI-C `$'` in is a word whose letters the typed
 * text never spelled (`gi\t config …`, `$'\x67it config …` inside an outer quoting), and
 * a spaced word of that shape reaches env as a payload whose head nothing typed — measured
 * in a throwaway, the payload form `env -S 'gi\t config user.name j'` errors in `env` while
 * `env -S $'\x67it config …'` writes the config, and a scan cannot tell them apart.
 */
function dynamicWord(w: Word): boolean {
  // A run-time value stands for a whole command line wherever it sits: `env -S "$P"` and
  // `env -S $P` exec whatever `$P` holds, and a backtick operand leaves the lexer an empty
  // word with the payload in the substitution reported beside it.
  if (w.dyn) return true;
  // A word the lexer left a backslash or an ANSI-C `$'` in is one whose head the typed text
  // never spelled (`gi\t config …`, `$'\x67it config …` inside an outer quoting) — how `git`
  // arrives unwritten. Some such spellings write nothing in this `env`, and a word scan
  // cannot tell them from the one that writes, so the shape is refused whole.
  return w.text.includes("\\") || (w.raw ?? w.text).includes("$'");
}

/** env options that take a separate word (`VALUE_OPTIONS.env`), whose value follows them. */
const OPTION_WITH_VALUE = new Set([
  "-u",
  "--unset",
  "-C",
  "--chdir",
  "-f",
  "--file",
  "-S",
  "--split-string",
  "-a",
  "--argv0",
]);

/** Words before the command word that the shell never runs: an assignment, or a keyword. */
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Keywords that precede a simple command without being one (`bash-destructive-write.ts`). */
const SHELL_KEYWORD = new Set([
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
  "{",
  "}",
  "!",
  "time",
]);

/** Runners that sit in front of a command without taking an operand of their own here. */
const RUNNERS = new Set([
  "command",
  "builtin",
  "exec",
  "nohup",
  "sudo",
  "doas",
  "nice",
  "setsid",
  "time",
  "watch",
]);

/**
 * The words of the simple command that are env's OWN: everything from the head through the
 * last word of env's option prefix — options, `NAME=` assignments, and the split-string flag
 * with its operand, spaced or glued — past the assignments, keywords and runner wrappers
 * (`command`, `builtin`, `sudo`, …) that stand before a command word without being one. The
 * scan stops at the first word that is neither an option nor an assignment: that word is the
 * command env runs (or, behind a split-string flag, the first word of the payload's command
 * line), and everything after it belongs to what env execs, not to env. Stopping there is
 * what keeps `env FOO=1 git status -S` from reading git's own `-S` as an env flag.
 *
 * `env` is recognised however it is named — bare, `/usr/bin/env`, `\env`.
 */
function envOwnWords(words: readonly Word[]): Word[] {
  const own: Word[] = [];
  let k = 0;
  // Words before the command: assignments and keywords the shell never runs, then runners
  // (`command`, `builtin`, `sudo`, …) which take no operand of their own here, so
  // `command env -S …` is the same `env` call. The walk stops at the command word, which
  // must be env — however named — or this is not an `env` call at all.
  while (k < words.length) {
    const text = words[k]?.text ?? "";
    if (ASSIGNMENT_WORD.test(text) || SHELL_KEYWORD.has(text) || RUNNERS.has(commandName(text))) {
      k++;
      continue;
    }
    break;
  }
  if (commandName(words[k]?.text ?? "") !== "env") return [];
  const at = k;
  for (; k < words.length; k++) {
    const w = words[k] as Word;
    own.push(w);
    // The head is env itself; behind it run options and the assignments env applies. A
    // valued option (`-u NAME`, `-C DIR`, `-S STRING`) contributes its value as the next
    // word, an ordinary word the scan would stop at — so the option word that takes a
    // value, and the word after it, both count as env's own. `-S` and `--split-string` sit
    // on that list: their operand is env's own text, and the words behind it are the
    // payload's command line.
    if (k > at && !w.text.startsWith("-") && !ASSIGNMENT_WORD.test(w.text)) break;
    if (k > at && OPTION_WITH_VALUE.has(w.text)) k++;
  }
  return own;
}

export function envSplitStringMentionsGit(words: readonly Word[]): boolean {
  const own = envOwnWords(words);
  if (own.length === 0) return false;
  // The tail env execs: everything from the end of its own option prefix, except that the
  // operand a SPACED flag took as the next word (`-S` then `STRING`) stays in the tail — it
  // is env's text and the payload's first word at once, and in `env -S $G config …` it is
  // the very word that builds the head no other word names. A GLUED flag (`-Sgit config …`)
  // carried its operand inside the flag word, so the tail starts after `own`.
  const spaced = own.length > 1 && splitFlagWord((own[own.length - 2] as Word).text);
  const after = words.slice(own.length - (spaced ? 1 : 0));
  const mentionsGit = words.some((x) => mentionsGitText(x.text));
  if (own.some((w) => splitFlagWord(w.text))) {
    // The flag is here. The call's own words settle the answer: the flag word itself (which
    // carries its operand when the quotes were glued), every word behind it (which the flag's
    // command receives, including an assignment word standing bare after `-S`), and the
    // operand the long flag carries after its own `=`. A dynamic word behind the flag counts
    // as naming git, because `git` is exactly what a run-time expansion builds there.
    return mentionsGit || after.some((x) => dynamicWord(x));
  }
  // No flag reached: a dynamic word in env's OPTION prefix could HAVE been one (the flag
  // itself in `env $F "$P"`), so the call is judged as if it carried the flag wherever the
  // rest of it is unreadable too.
  return own.some((w) => dynamicWord(w)) && (mentionsGit || after.some((x) => dynamicWord(x)));
}

/**
 * Whether one word is `env`'s split-string flag in any spelling: the long name, an
 * abbreviation of it down to `--sp` (bare, or carrying its value after `=`), or a short
 * cluster carrying `S` (`-S`, `-iS`, `-SVALUE`, `-iSVALUE`, and the glued word the lexer
 * produces for `env -S'…'`). Exported for `leadingAssignments`
 * (`git-config-command-env.ts`), which stops its scan where the flag is met: the words
 * behind it are env's operand, re-tokenised by env and not words the shell wrote.
 */
export function isSplitStringFlag(text: string): boolean {
  return text.startsWith("-") && splitFlagWord(text);
}

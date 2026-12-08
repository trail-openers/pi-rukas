/**
 * git-config-env-split — the rule for `env`'s split-string flag (#2880).
 *
 * `env -S <string>` / `env --split-string <string>` re-splits its operand on whitespace
 * and execs the words it gets, so `env -S GIT_DIR=<checkout>/.git git config user.name x`
 * IS a shared-config write. The flag has no one shape: spaced (`env -S '…'`), glued
 * (`env -S'…'`, which the shared lexer hands over as the single word `-Sgit config …`
 * once it consumed the quotes), bare-flag-with-assignment-word (`env -S GIT_DIR=… git
 * …`), long, abbreviated, and inside a cluster (`-iS`).
 *
 * Five rounds of this guard judged the payload — extracting it, un-quoting it, lexing it,
 * asking its legs, and then asking whether its words MENTIONED `git` — and each round found
 * another spelling whose payload the judge read as nothing. The last one needed no quoting
 * trick at all: `env -S "g''it config user.name x"` reaches `execve` as `git` because env
 * removes the quote pair the shell already consumed, so no typed word contains the substring
 * `git` and no word is dynamic. A text predicate over the payload cannot be complete, and
 * the payload is exactly what this module no longer reads.
 *
 * ## The rule
 *
 * - scan env's own options, stopping at the first word that is neither an option nor an
 *   `NAME=` assignment (that word is env's command, and anything after it is its argument —
 *   `env FOO=1 git status -S` and `git log -S foo` carry no env flag);
 * - **any `env` call whose option prefix carries a split-string flag in ANY spelling is
 *   refused, whatever its payload says.** `env -S 'echo hello'` and `env -S ''` are refused
 *   with the rest; `env -S` exists for shebang lines and no agent here needs it, so the
 *   refusal text tells the caller to run the program directly;
 * - **an `env` call whose OPTION words carry a dynamic word is refused too** (`env $F '…'`,
 *   `env "$@"`): that word could have been the flag, so the call's shape is unreadable even
 *   when nothing names git.
 *
 * ## Threat model, and what is a residual
 *
 * The guard defends against ACCIDENTAL writes: a plain `git config` / `git remote` write, or
 * a probe whose cwd resolves up into the checkout. Deliberately obfuscated commands — hidden
 * words, wrapper families, interpreters, indirect execution — are a documented residual,
 * because the runtime gate is a soft fence and confinement is the sandbox's job. That is why
 * this rule asks nothing of the payload: reading it is what produced five rounds of
 * whack-a-mole over spellings, and a word scan is no match for a determined caller anyway.
 *
 * ## What stays open
 *
 * Any `env` call with no split-string flag and no dynamic option word is untouched: the
 * non-`-S` command-word assignment arm (`env GIT_DIR=… git config …`) is still resolved
 * normally by `commandEnvAssignments` in `git-config-command-env.ts`. `env -s` (lower case)
 * is env's own flag and not the split flag — `env -s 'git status'` runs. git's own `-S`
 * pickaxe is not an env option, because the scan stops at env's command word.
 *
 * ## The measured flag grammar
 *
 * Measured with the real `env` on this host (uutils coreutils 0.10) from a throwaway
 * directory under the system temp dir, with a harmless payload only — no git was run for
 * this table. env accepts the flag as the short `-S` (alone, in a cluster before or after
 * `i`/`0`/`a`, glued to its value or spaced) and the long `--split-string` (bare, or with
 * its value glued after `=`). Its clap abbreviation matching accepts BOTH operand spellings
 * — the spaced word and the value glued after `=` — for EVERY prefix down to `--s`, so
 * `--split=VALUE` execs `VALUE` exactly as `--split-string=VALUE` does. So the detector below
 * asks one question of any long word: is what precedes its `=` a prefix of `split-string`?
 * That covers the exact name bare or `=`, every `--s…` prefix bare or `=`, and any short
 * cluster carrying a capital `S`. The whole name may also carry its operand glued directly —
 * measured `env --split-string'echo hi'` execs `hi` — which is the one word the shared lexer
 * hands over for that spelling, so any long word that BEGINS with the full name is the flag.
 * A glued ABBREVIATION (`--split'echo hi'`) is no flag: real `env` rejects that word, and the
 * prefix test below is what says so. A word the lexer marked dynamic is never
 * called the flag — env's option walk had already stopped at it, and the dynamic-option arm
 * above refuses that call instead.
 */

import type { Word } from "./write-fence-bash-lex.ts";
import { commandName } from "./write-fence-bash-split.ts";

/**
 * A prefix of `--split-string` that env accepts as the flag: anything from `--s` up to the
 * whole name. A word past the real name (`--splitx`) is no prefix, and env rejects it rather
 * than splitting anything.
 */
const SPLIT_LONG = /^--s(?:p(?:l(?:i(?:t(?:-(?:s(?:t(?:r(?:i(?:n(?:g)?)?)?)?)?)?)?)?)?)?)?$/;

/**
 * Whether one word of env's option prefix is a split-string flag in some spelling.
 *
 * The word's TEXT is the whole question: an option word beginning with a capital `S`
 * carries everything after that `S` as the string env will split, the whole long name carries
 * everything after it as that string, and an abbreviation of the long name takes its operand
 * from the next word or after its own `=` — clap matches the `=` form for every abbreviation,
 * not only the exact name.
 *
 * A dynamic word is never called the flag by name: a run-time value cannot be read as a
 * cluster, and env's option walk had already stopped at it. The call that carries such a
 * word is refused by the dynamic arm of `envSplitStringCall` instead — the two arms are ONE
 * rule, so an unreadable option word counts as a possible flag there and not here, which is
 * what keeps a detector narrowed on either side from going quietly green.
 */
function splitFlagWord(text: string): boolean {
  if (text.includes("$") || text.includes("`")) return false;
  // The `=` form is the same flag as the spaced one: env's clap matching takes any prefix of
  // `split-string` down to `--s` with its operand glued, so the tail after `=` is dropped and
  // the one prefix test below is asked of what precedes it. A word with no `=` is unchanged
  // here and reads as itself.
  if (text.startsWith("--"))
    return text.startsWith("--split-string") || SPLIT_LONG.test(text.split("=")[0] ?? "");
  // A short cluster carrying `S` — `-S`, `-iS`, `-SVALUE`, `-iSVALUE`, `-0S`, `-Sn`, and the
  // one word the lexer produces for `env -S'git config x'`. An option word beginning with any
  // letter before `S` other than `S` itself (`-s`, `-v`, `-i`, `-0`) is env's own flag and
  // carries no operand. The arm is inline here so a drift check reads the detector itself.
  return /^-[A-Za-z0-9]*S/.test(text);
}

/**
 * Whether one word is `env`'s split-string flag in any spelling: the long name, an
 * abbreviation of it down to `--s` (bare, or carrying its value after `=`), or a short
 * cluster carrying `S` (`-S`, `-iS`, `-SVALUE`, `-iSVALUE`, and the glued word the lexer
 * produces for `env -S'…'`). Exported for `leadingAssignments`
 * (`git-config-command-env.ts`), which stops its scan where the flag is met: the words
 * behind it are env's operand, re-tokenised by env and not words the shell wrote. Also the
 * entry point the grammar table of `lib/git-config-env-grammar.ts` is checked against.
 */
export function isSplitStringFlag(text: string): boolean {
  return text.startsWith("-") && splitFlagWord(text);
}

/**
 * Whether one word is unreadable at scan time. `dyn` is the lexer's own run-time marker
 * (`$VAR`, `$(…)`, backticks, `~-`) and stays authoritative: a word the lexer cleared is
 * literal text, and the bytes it consumed (`\$`, `\x67`) are not searched for in it. A word
 * the lexer left a backslash or an ANSI-C `$'` in is one whose letters the typed text never
 * spelled (`gi\t …`, `$'\x67 …`) — a word env may or may not have received at all, and a
 * scan that reads words cannot tell the two apart.
 */
function dynamicWord(w: Word): boolean {
  if (w.dyn) return true;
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
    // on that list: their operand is env's own text.
    if (k > at && !w.text.startsWith("-") && !ASSIGNMENT_WORD.test(w.text)) break;
    if (k > at && OPTION_WITH_VALUE.has(w.text)) k++;
  }
  return own;
}

/**
 * Whether an `env` call is one this guard refuses without reading: it carries the
 * split-string flag in any spelling, or a dynamic word among its options where the flag
 * could have stood. Nothing here asks what the call runs.
 *
 * The two arms are one rule and both are asked of EVERY option word, the head word `env`
 * included: a word the lexer marked dynamic (`$F`, `$(…)`, a backtick) counts as a possible
 * flag whatever its name, so `env $F 'git status'` is refused on the same term that refuses
 * `env -S 'echo hello'`.
 */
export function envSplitStringCall(words: readonly Word[]): boolean {
  const own = envOwnWords(words);
  if (own.length === 0) return false;
  // The flag arm first, then the arm that reads an unreadable option word as a possible flag.
  return own.some((w) => splitFlagWord(w.text)) || own.some((w) => dynamicWord(w));
}

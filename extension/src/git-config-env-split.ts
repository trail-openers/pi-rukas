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
import {
  ASSIGNMENT,
  KEYWORDS,
  commandName,
  isWrapper,
  wrapperArgCount,
} from "./write-fence-bash-split.ts";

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

/**
 * The words of the simple command that are env's OWN: the head and its option prefix —
 * options, `NAME=` assignments, and the split-string flag with its operand, spaced or glued.
 * Everything that stands IN FRONT of the command word (assignments, keywords, and every
 * wrapper that runs its operand as the command, with its valued options and durations —
 * `nice -n 5`, `timeout 10`, `stdbuf -o0`, `ionice -c3`, `xargs -I@`, `watch -n 1`, `sudo`,
 * `nohup`, `command`) is stepped over by the SAME walk the classifier's strip uses —
 * `wrapperArgCount` in `write-fence-bash-split.ts`, the function `stripPrefix` calls to reach
 * the command behind a wrapper, and which `collect()` in `git-config-write-classify.ts` runs
 * over these very words. The walk STOPS at `env` rather than consuming it, because env is the
 * call this rule is about and its `-S` operand is env's own text, not a command line — taking
 * the strip's own answer would have `env -S '…'` arrive as no words at all. From env, the scan
 * stops at the first word that is neither an option nor an assignment: that word is the command
 * env runs, and everything after it belongs to what env execs. Stopping there is what keeps
 * `env FOO=1 git status -S` from reading git's own `-S` as an env flag.
 *
 * There is deliberately NO second list of wrapper names here. An earlier shape carried its own
 * short list of zero-operand runners and stopped at the first wrapper that takes an operand of
 * its own, so `nice -n 5 env -S '<payload>'` was not an env call to this rule while the
 * classifier's strip walked straight past `nice -n 5` and reported no git call at all — two
 * lists disagreeing in the permissive direction. One list, read through the shared walk, cannot
 * disagree with itself.
 *
 * `env` is recognised however it is named — bare, `/usr/bin/env`, `\env` — and however many
 * wrappers stand in front of it.
 */
function envOwnWords(words: readonly Word[]): Word[] {
  let argv: readonly Word[] = words;
  for (;;) {
    const head = argv[0]?.text ?? "";
    // The strip's own front-of-command words: an assignment may be the command's rather than
    // env's, and a keyword precedes a command without being one — both steps of the same walk.
    if (argv.length > 0 && (ASSIGNMENT.test(head) || KEYWORDS.has(head))) {
      argv = argv.slice(1);
      continue;
    }
    const name = commandName(head);
    // The walk stops at the command it reaches: here it must be env, or this is no env call.
    if (name === "env" || !isWrapper(name)) break;
    argv = argv.slice(1 + wrapperArgCount(name, argv.slice(1), []));
  }
  if (commandName(argv[0]?.text ?? "") !== "env") return [];
  const own: Word[] = [];
  for (let k = 0; k < argv.length; k++) {
    const w = argv[k] as Word;
    own.push(w);
    // The head is env itself; behind it run options and the assignments env applies. A
    // valued option (`-u NAME`, `-C DIR`, `-S STRING`) contributes its value as the next
    // word, an ordinary word the scan would stop at — so the option word that takes a
    // value, and the word after it, both count as env's own. `-S` and `--split-string` sit
    // on that list: their operand is env's own text.
    if (k > 0 && !w.text.startsWith("-") && !ASSIGNMENT.test(w.text)) break;
    // env's valued options, read off the shared table the strip reads — `VALUE_OPTIONS.env`.
    // A glued spelling (`--split-string=VALUE`) carries its own value and waits for none.
    if (k > 0 && ENV_VALUED_OPTIONS.includes(w.text) && !w.text.includes("=")) k++;
  }
  return own;
}

/**
 * `env` options that take a SEPARATE word, so the walk consumes their value too. The list is
 * env's own option grammar and is wider than the write strip's `VALUE_OPTIONS.env`, which names
 * only the options a REMOVER can hide behind: dropping `-C DIR`/`-f FILE`/`-a NAME` here made
 * the word behind one of them read as env's command word, and `env -C /tmp -S '<payload>'` —
 * a real split-string call — was no longer the flag call this rule refuses.
 */
const ENV_VALUED_OPTIONS = [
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
];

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

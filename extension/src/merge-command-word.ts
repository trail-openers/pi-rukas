/**
 * merge-command-word — the command-word answer in the merge classifier: a
 * command whose every simple command word reaches no forge is not held for a
 * merge word in its ARGUMENTS (#2390).
 *
 * The trigger (merge-trigger.ts) reads the raw text, so the word `merge` in a
 * quoted memory argument — `vipune add "… gh pr merge 12 …"` — a branch name
 * (`git checkout -b fix/forge-merge-x`), a file path (`ls extension/src/
 * forge-merge.ts`) or a test path (`bun run smoke-tests/test-merge-guard.ts`)
 * started the whole pipeline, and the fallback in merge-allowlist.ts then
 * refused the command as `not-a-forge-command`. What a command executes is
 * decided by its command words, not by its arguments; #1559 already said that
 * for `cat`/`printf`/`echo` writes (merge-inert-write.ts) and this module is the
 * same seam, widened from five text-writing words to every word that cannot reach
 * a forge.
 *
 * It is a POSITIVE rule — this answers `true` only for a shape it can PROVE
 * inert, and `false` (today's path) for anything it cannot. Three checks, all
 * over the whole line, any one of them failing answers `false`:
 *
 *   1. NOTHING RUNS A COMMAND, ANYWHERE. `bash-destructive-write.simpleCommands`
 *      splits on every unquoted separator (`;`, `|`, `&`, newline, `(`, `)`) AND
 *      opens every `$(…)` and backtick body as its own command, so a substitution
 *      in an argument of an otherwise inert command is still a command whose words
 *      are read here — `echo "$(gh pr merge 1)"` is refused by check 2, not by
 *      luck. A command with no simple command at all, or one with an empty word
 *      list, is not proved.
 *   2. NO WORD NAMES A FORGE OR A RUNNER, AND NO SEGMENT PAIRS A CODE FLAG WITH A
 *      SHELL OR INTERPRETER WORD. Two rules, each asked of the WHOLE segment:
 *
 *        (a) no word of it is on a deny list — the forge CLIs (in any spelling,
 *            including a path-qualified basename: `/usr/bin/gh` is `gh`), the HTTP
 *            clients, `xargs`, the runners, and the heads that LAUNCH another
 *            command with its arguments (`ssh`, `docker`, `kubectl`, `su`, `tmux`,
 *            `flock`, `nsenter`, `chroot`, `runuser`, `script`, `watch`,
 *            `parallel`, …); and
 *
 *        (b) if ANY word of it is a code-taking flag (`-c`, `-e`, `-p`, a combined
 *            short flag such as `-lc` or `-ce`, `-E`, `--eval`, `--command`,
 *            `--print`, `--exec`, `deno eval`), then NO word of it may name a
 *            shell or an interpreter (`sh`, `bash`, `zsh`, `dash`, `ksh`, `fish`,
 *            `python*`, `node`, `bun`, `deno`, `ruby`, `perl`, `php`, `lua`,
 *            `eval`).
 *
 *      Rule (b) asks nothing about WHICH word is the command word and nothing
 *      about whose option the flag is. That is deliberate. The guard reads the
 *      command text and knows the option sets of shells and interpreters only; it
 *      cannot tell a tool's own `-c` switch from a shell hand-off, and a quoted
 *      payload is ONE word that no word comparison ever opens. So the shape that
 *      pairs the two is held — `echo ok sh -c 'gh pr merge 1'` runs `sh` with the
 *      merge as its command string, and `vipune add bash -c merge` (four arguments
 *      to `vipune`, where `-c` is `vipune`'s own switch) is held with it because
 *      the guard cannot tell the two apart from the text. Releasing one means
 *      releasing the other; the hold is the answer the guard can defend.
 *
 *      A path's dotted extension is stripped before the comparison, which is what
 *      lets a SCRIPT FILE run stay exempt while the interpreter's own bare name is
 *      denied (#2390 R1): `python3 scripts/order.py` keys to a word not on the
 *      list, `python3` keys to itself, and `bun run
 *      smoke-tests/test-merge-guard.ts` keys its last segment to
 *      `test-merge-guard`.
 *   3. EVERY COMMAND WORD IS LITERALLY READABLE (#2390 R5), and nothing the lexer
 *      cannot see is excused. The word bash would exec must be present after
 *      `unwrap` and hold none of `$`, `` ` ``, `\`, `"` or `'`. Separately, the
 *      RAW text is refused for: a `$`, a backtick, a `\` outside single quotes, or
 *      a quote inside a double-quoted word (a double-quoted `$(…)`/`` ` ``/`\"`
 *      still runs); an assignment prefix (`FOO=1 …`, which `unwrap` drops without
 *      judging, so `FOO=$(…) vipune add merge` cannot slip past); a redirection
 *      (`>`, `2>`, `>&1`, `<f`, `<<<`, `<(`); a brace group or a comment; and a
 *      command word given as a PATH (`/usr/local/bin/x`, `./deploy.sh`, `~/bin/x`)
 *      or as a bare word containing `/` (`./x`), because a path may be a script. A
 *      word that merely CONTAINS `/` as part of a name — `origin/main`,
 *      `fix/forge-merge-x`, `extension/src/forge-merge.ts` — is a name, not a path,
 *      and stays excusable.
 *
 * Held by design rather than by rule: a package runner (`npx`, `bunx`, `uvx`,
 * `pnpm dlx`) and a package manager whose verb runs fetched or lifecycle code
 * (`npm install`, `pip install`, `yarn add`, `cargo install`, `npm run`). The
 * issue leaves those to the implementer, and each one executes bytes this guard
 * cannot read.
 *
 * Linear: one `simpleCommands` walk plus a bounded test per word, and a command
 * this excuses never reaches the bound, the trigger or the grammar at all. Pinned
 * by the 30 kB BIG_COMMANDS row in lib/merge-allowlist-harness.ts.
 */

import { simpleCommands, unwrap } from "./bash-destructive-write.ts";
import {
  ARITHMETIC,
  ASSIGNMENT,
  EVAL_WORD,
  GIT_HELPER,
  PATH_HEAD,
  REDIRECT_WORD,
  commandWordExemptionEnabled,
  deniedText,
  hasQuotedCommandWord,
  isCodeTakingFlag,
  unreadableShape,
  wordKey,
} from "./merge-command-classify.ts";
import {
  CODE_RUNNING_HEADS,
  CODE_RUNNING_PACKAGE_VERBS,
  CODE_TAKEN_HEADS,
  COMMAND_WORD_ONLY,
  DENIED_WORDS,
  FORGE_CLIS,
  GH_NON_LANDING_PAIRS,
  INTERPRETERS,
  LAUNCHING_HEADS,
  PACKAGE_MANAGERS,
} from "./merge-command-words.ts";

import { MERGE_COMMAND_SIZE_BOUND } from "./merge-size.ts";

/**
 * The wrappers whose OWN name bash execs, and which run one of their OWN arguments
 * as a program: `nohup CMD …` execs `CMD` (nohup's whole job is an `execvp` of its
 * argv), `watch CMD` runs its argument as a command line on every repeat, `script`
 * runs a shell over its argument, `setsid` and `parallel` launch what they are
 * given. A quoted word after one of these is exactly such an argument, and the
 * lexer's quote removal hides that fact from the word list, so the RAW segment is
 * the only text that still shows it: `nohup 'gh pr merge 17 --squash'` runs the
 * merge, and base held it.
 */
const RUNS_A_QUOTED_WORD = new Set(["nohup", "watch", "script", "setsid", "parallel"]);

/**
 * The wrappers whose payload's OWN command word is what bash execs. `unwrap` sees
 * through these, so a word quoted to the WRAPPER is a word the guard has not read
 * (`env 'gh' pr merge 1`, `sudo "gh" pr merge 1`): the segment is simply not proved
 * inert, which is R5's rule applied one word further out than the head.
 */
const TRANSPARENT_WRAPPERS = new Set([
  "env",
  "command",
  "builtin",
  "exec",
  "sudo",
  "doas",
  "timeout",
  "gtimeout",
  "nice",
  "ionice",
  "stdbuf",
  "time",
  "caffeinate",
]);

/** The first word of a raw segment that is not a `VAR=value` prefix. */
function rawHead(toks: readonly string[]): string {
  for (const w of toks) if (!/^[A-Za-z_]\w*=/.test(w)) return w;
  return "";
}

/**
 * The raw text of each simple command, split on the SAME unquoted separators
 * `simpleCommands` splits on (`;`, `|`, `&`, newline, `(`, `)`) — but WITHOUT its
 * quote removal, and without opening `$(…)`: the caller only asks whether a word
 * was spelled with a quote, and every other unreadable shape (a `$`, a backtick,
 * an unbalanced quote, a brace group, a comment) `unreadableShape` and
 * `hasQuotedCommandWord` already refused before this ran. Splitting on a character
 * INSIDE a quote would cut a prose word in half and call half of it a command word,
 * which is why the quotes are tracked rather than ignored.
 */
function rawSegments(src: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | undefined;
  const flush = (): void => {
    if (cur.trim() !== "") out.push(cur);
    cur = "";
  };
  for (const ch of src) {
    if (quote !== undefined) {
      cur += ch;
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&" || ch === "\n" || ch === "(" || ch === ")") {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

/**
 * Whether a wrapper word makes its segment unprovable or runs one of its own
 * arguments, judged on the RAW segment text — the lexer removes the quotes that
 * mark a word as the wrapper's argument, so this is the one place that can still
 * see them (#2390 fix wave).
 */
function wrapperDenies(rawSegment: string): boolean {
  const toks = rawSegment
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "");
  const head = rawHead(toks);
  const name = (head.split("/").pop() ?? "").toLowerCase();
  if (name === "") return false;
  if (RUNS_A_QUOTED_WORD.has(name)) {
    // Any word after the wrapper that was spelled with a quote could be the
    // program it execs.
    return toks.some((w) => /^["']/.test(w) || /^\\/.test(w));
  }
  if (TRANSPARENT_WRAPPERS.has(name)) {
    // The words `unwrap` skipped must still be readable command words: a quoted one
    // is a word the guard never judged, so nothing about the command is proved.
    return toks.some((w) => /^["']/.test(w) || /^\\/.test(w));
  }
  return false;
}

/**
 * Whether a word denies the command as its COMMAND WORD: a package manager (whose
 * verb the caller reads), any other denied word, or an interpreter — the latter
 * refused here rather than in the whole-line scan, so a script-file run stays
 * exempt.
 *
 * An interpreter is excused when it is provably running a FILE: one whose argv
 * holds a word with a dotted extension (`python3 scripts/order.py …`, the row
 * #2390 reports), or `bun run NAME` / `deno run NAME`, whose argument is a package
 * script the runner executes from the manifest the guard cannot read — the file
 * contents are argv to the script, not commands bash runs.
 *
 * Held: a bare `python3` (a REPL), `python3 NAME` (a MODULE import, which executes
 * at import time), `bun FILE`/`node FILE`/`deno FILE` — where the guard cannot read
 * the file, and a shell script spelled as a positional file is exactly the shape
 * #2390 R1 holds — and any interpreter handed a code flag (`python3 -c …`, matched
 * by `deniedWord`) whatever follows it. The caller passes the FULL segment words,
 * not the unwrapped argv: `unwrap` drops the head it just identified, and the `-c`
 * that makes an interpreter run is the word right after it.
 */
function deniedHead(w: string, rest: readonly string[]): boolean {
  const lower = w.toLowerCase();
  if (PACKAGE_MANAGERS.has(lower)) return true; // its verb is read by the caller
  if (COMMAND_WORD_ONLY.has(lower)) return true; // a shell: its file run is unreadable
  // A word that runs ANOTHER command with its arguments is refused as a command
  // word exactly like `xargs`: `ssh host 'gh pr merge 1'`, `docker run img gh pr
  // merge 1` and `kubectl exec pod -- gh pr merge 1` all exec the forge CLI on the
  // far side, and no word of this text is ever compared to the guard.
  if (LAUNCHING_HEADS.has(lower) || LAUNCHING_HEADS.has(wordKey(w))) return true;
  if (DENIED_WORDS.has(lower) || FORGE_CLIS.has(lower)) return true;
  const key = wordKey(w);
  if (COMMAND_WORD_ONLY.has(key)) return true;
  if (DENIED_WORDS.has(key) || FORGE_CLIS.has(key)) return true;
  if (!INTERPRETERS.has(key)) return false;
  if (rest.some((a) => a !== w && /\.[a-z][a-z0-9]*$/i.test(a))) {
    // A named FILE is data to the program, not a command bash runs — the row
    // #2390 reports (`python3 scripts/order.py --why "…"`, `bun run
    // smoke-tests/test-merge-guard.ts`). An interpreter whose argv carries NO
    // file name stays held below: a bare `python3` is a REPL and `python3 NAME`
    // imports and executes a module.
    return false;
  }
  // A package-script run (`bun run NAME`, `deno run NAME`) and a build invocation
  // (`bun run build`) name no file the guard can read, but neither can execute a
  // line of the command text: the merge word is an argument to a script the
  // manifest names. `test`/`exec`/`dlx` are not excused — they run fetched or
  // arbitrary code — and a bare `bun run` names nothing at all. `rest` is the raw
  // segment word list and still holds the head, so the verb is at index 1. A
  // positional argument that names a FILE (`bun run scripts/merge-report.ts`) is
  // excused by the branch above, so it must not reach here by losing its suffix.
  if (
    rest[1] === "run" &&
    rest
      .slice(2)
      .some(
        (a) =>
          !a.startsWith("-") &&
          !CODE_RUNNING_PACKAGE_VERBS.has(wordKey(a)) &&
          !wordKey(a).includes("."),
      )
  )
    return false;
  return true;
}

/**
 * The pair the whole-segment launcher rule waits on: a word of the segment that
 * could BE the program a launcher runs. Three shapes, each a real payload and none
 * of them prose the guard has already released:
 *
 *   - a word that was spelled with a quote AND carries a space inside it
 *     (`ssh host 'gh pr merge 1'`) — a quoted single word is ordinary prose
 *     (`vipune add "the ssh host ran the merge guard"`) and stays released, while a
 *     quoted multi-word string is exactly what `ssh`/`tmux`/`docker` take as a
 *     command line;
 *   - a word that names a forge or a denied runner/client (`kubectl exec p -- gh
 *     pr merge 1`) — the far side runs it, so `deniedWord` would have refused the
 *     segment had it not first been excused by the non-landing `gh` pair rule;
 *   - a word carrying a code flag, glued or spaced (`docker run img -e"…"`), which
 *     the code-pair rule above may already have refused.
 *
 * A bare word is none of these, so `vipune add ssh config notes merge` and
 * `ls /usr/bin/ssh merge-notes.md` answer none: the launcher name is an argument
 * with nothing beside it shaped like a command.
 */
function hasPayloadWord(words: readonly string[], raw: string): boolean {
  for (const w of words) {
    // The two payload shapes are asked of what bash hands the PROGRAM (`argv`), not
    // of the raw segment: a here-doc body or a comment carries spaces that no word
    // of the command carries, and reading them as a payload would hold
    // `python3 script.py --why "the merge guard …"` — a file run whose prose spells
    // the word, which #2390 releases.
    if (deniedText(w) || FORGE_CLIS.has(w.toLowerCase())) return true;
    if (isCodeTakingFlag(w)) return true;
  }
  // A word bash joined from more than one token — the lexer gives `gh pr merge 1` as
  // ONE word for a quoted `'gh pr merge 1'` — is the shape a launcher takes as its
  // command line. Spacing is asked of the RAW segment only to locate a QUOTED run
  // (the lexer removes the spaces that mark it): a quoted run holding a space is the
  // payload. A quoted single word (`vipune add "the ssh host ran the merge guard"`)
  // has no space inside its quotes and stays prose — the false hold #2390 removes.
  return /[^\\s]["'][^"'\s]+ [^"']*["']/.test(raw) && words.some((w) => /\s/.test(w));
}

/**
 * Whether one word of a command line denies the command outright. The deny lists
 * only: the forge CLIs, HTTP clients, runners, wrappers and reserved words, in any
 * spelling (`deniedText` reads the bare word, its extension-stripped key, and a
 * path's final segment, which is what bash would exec).
 *
 * `LAUNCHING_HEADS` is the one name here that is NOT denied wherever it sits: the
 * launcher class is refused in command position by `deniedHead`, and elsewhere only
 * when the segment also carries a payload-shaped word (see
 * `LAUNCHING_HEADS`' own comment — a launcher argument that merely spells the word
 * is the false hold #2390 exists to remove).
 *
 * The shell/interpreter word and the code flag are NOT decided here. They are a
 * PAIR, and a pair is a property of the segment rather than of either word, so the
 * caller asks it once per segment (see `segmentRunsCode`).
 */
function deniedWord(w: string): boolean {
  if (w === "-") return true; // `python3 - <<EOF`, `node -`: code from stdin.
  return deniedText(w); // forge CLI, runner, HTTP client, wrapper — in any spelling
}

/**
 * Whether the words of one segment pair a code-taking flag with a shell or
 * interpreter word (#2390), or a LAUNCHING word with a payload-shaped word (#2390
 * fix wave).
 *
 * Both halves are asked of EVERY word of the segment, the command position
 * included, and neither means anything alone: the flag is what hands a program its
 * code, and the shell or interpreter word is the program that would read it. Asked
 * of the segment rather than of the command word, the rule sees
 * `echo ok sh -c 'gh pr merge 1'` — `echo` execs, `sh` sits in the arguments and
 * `-c` belongs to `sh`, and the payload is one quoted word no word comparison ever
 * opened.
 *
 * The launcher half is the same argument one class wider. `ssh`, `docker`, `tmux`,
 * `flock`, `kubectl` and their kin run what they are handed, and
 * `strace -f ssh host 'gh pr merge 1'` puts the launcher in an ARGUMENT position
 * where `deniedHead` never looks. The rule therefore denies a launcher word ANYWHERE
 * in a segment that also carries a payload-shaped word (`hasPayloadWord`): a quoted
 * multi-word string, a forge word, or a code flag. Prose is not payload-shaped, so
 * `vipune add "ssh into the host and run gh pr merge" --memory-type guard` (the
 * launcher inside one quoted prose word), `noni order add 5 --why "… merge …"` and
 * `rg ssh extension/src` stay released.
 *
 * It also holds `vipune add bash -c merge`, which execs nothing but `vipune`: from
 * the text the guard has, that line and the one above are the same shape, and the
 * guard does not know `vipune`'s option set well enough to call its `-c` a switch.
 * The released shapes are the ones where NO word of the segment names a shell or
 * interpreter (`vipune add "… gh pr merge 12 …" --memory-type guard`, `rg -c f`)
 * or where no code flag appears (`vipune add bash merge`, `mkdir -p tmp/x`).
 *
 * The flag test is a LETTER class, not an option table — `-c`, `-e`, `-p`, `-lc`,
 * `-ce`, `-E`, `-r`, a value GLUED to the letter or to `--eval=`, or one of the
 * literal long names — because the guard can only ever recognise the spelling (see
 * `isCodeTakingFlag`). The runner test reads what bash would EXEC
 * (`/usr/local/bin/bash` is `bash`), so a path-qualified interpreter is read as the
 * program it is.
 */
function segmentRunsCode(words: readonly string[], argv: readonly string[], raw: string): boolean {
  let codeFlag = false;
  let runner = false;
  let launcher = false;
  for (const w of words) {
    // ONE predicate (`isCodeTakingFlag`) answers this and the trigger's code view:
    // the flag may be a bare `-`, a short cluster, or a long option whose payload
    // is GLUED to it (`-e"system(…)"`, `--eval="…"`).
    if (isCodeTakingFlag(w)) codeFlag = true;
    // `deno eval …`, `node eval …`: the bare-verb form of an inline-code run. It
    // counts as the flag half, so `ls f deno eval 'gh pr merge 1'` is a hold and
    // `vipune add 'eval merge'` — a word holding prose, with no flag beside it —
    // is not.
    if (w !== "-" && EVAL_WORD.test(w)) codeFlag = true;
    const base = w.includes("/") ? (w.split("/").pop() ?? w) : w;
    if (CODE_RUNNING_HEADS.has(wordKey(base))) runner = true;
    // The whole word only, lowercased — NOT a path's basename, and NOT a name whose
    // dotted suffix `wordKey` would strip. A file named for a launcher (`script.py`,
    // `ssh-config.md`) is data, not the program, and `wordKey("script.py")` would key
    // it to the launcher word `script`. `deniedHead` is the rule that refuses a
    // launcher in COMMAND position (where `wordKey` is right, because a path there is
    // what bash execs); the any-position rule is about a word that IS the launcher
    // sitting among the arguments.
    if (LAUNCHING_HEADS.has(w.toLowerCase())) launcher = true;
    if (codeFlag && runner) return true;
    if (launcher && hasPayloadWord(argv, raw)) return true;
  }
  return false;
}

function deniedPackageVerb(words: string[]): boolean {
  for (let i = 0; i < words.length; i += 1) {
    const key = wordKey(words[i] ?? "");
    if (!PACKAGE_MANAGERS.has(key) && !key.startsWith("npm") && !key.startsWith("pip")) continue;
    for (let j = i + 1; j < words.length; j += 1) {
      const next = wordKey(words[j] ?? "");
      if (next === "" || (words[j] ?? "").startsWith("-")) continue;
      // The first readable non-flag word after the manager is its verb.
      return CODE_RUNNING_PACKAGE_VERBS.has(next);
    }
    return false;
  }
  return false;
}

/**
 * The `noun verb` pair of a `gh` invocation, POSITIONALLY: the first two words that
 * are not an option, skipping a repo selector together with its VALUE
 * (`gh -R o/r pr comment 5` → `pr comment`). A flag the guard does not know is not
 * skipped blindly — `gh --some-flag pr merge 12` hides a mutating verb behind it,
 * so a pair formed past an unknown flag is no pair at all and the command keeps
 * today's verdict rather than reaching the non-landing allowlist.
 *
 * Only `-R`/`--repo` and their glued forms take a value here, because that is the
 * one global selector this classifier reads (`gh pr merge 17 -R o/r` and
 * `gh --repo=o/r pr merge 17` are both accepted merge shapes). A `gh` invocation
 * whose command word is not literally `gh` (`hubcli`, `GH`) forms no pair: the
 * exemption never reaches past the real CLI.
 */
function ghPair(argv: readonly string[]): string {
  if (argv[0] !== "gh") return "";
  const rest: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i] ?? "";
    if (/^-R$/.test(w) || /^--repo(=|$)/i.test(w)) {
      i += 1; // the selector and its value contribute nothing to the pair
      continue;
    }
    if (w.startsWith("-")) return ""; // an option the classifier does not read
    rest.push(w);
    if (rest.length === 2) break;
  }
  return `${rest[0] ?? ""} ${rest[1] ?? ""}`.toLowerCase();
}

/** Whether a `gh` segment's subcommand pair is one that cannot land a PR. */
function ghPairIsNonLanding(argv: readonly string[]): boolean {
  return GH_NON_LANDING_PAIRS.has(ghPair(argv));
}

/** The two flags whose VALUE is the text a creation sends to the forge. */
const BODY_FLAGS = new Set(["--body", "-b"]);

/**
 * Whether a `gh pr create` / `gh issue create` segment carries an INLINE body that
 * spells a merge (#962). The classifier's own read allowlist refuses a creation
 * with a body flag before excusing it, and the command-word rule must agree: an
 * inline `--body "… gh pr merge 12 …"` reaches the forge as the PR text, so the
 * words in it are not inert prose the way a `--body-file` name is. `--body-file`
 * and `--title` stay excusable — a file's contents are not command words and a
 * title cannot execute.
 */
function ghCreationCarriesBody(argv: readonly string[]): boolean {
  const pair = ghPair(argv);
  if (pair !== "pr create" && pair !== "issue create") return false;
  return argv.some((w) => {
    if (BODY_FLAGS.has(w)) return true;
    const eq = w.indexOf("=");
    return eq > 0 && BODY_FLAGS.has(w.slice(0, eq));
  });
}

/**
 * The switch (#2390 R7), defined in `merge-command-classify.ts` and re-exported
 * here so the classifier's TWO #2390 behaviours — this predicate and the
 * `timeout` wrapper in `merge-allowlist.ts` — consult one reader (that module
 * gives why it is read at call time). `"0"` restores the pre-#2390 classifier
 * byte for byte: every command the trigger fired on goes to the grammar and the
 * fallback exactly as before, including the `not-a-forge-command` holds for a
 * memory write, a branch name or a file path that spells the word, and the
 * opaque `timeout` wrapper. It exists because this widens a guard that protects
 * merges: an operator who wants the old over-refusal back — the version that
 * never excuses a command on its words — gets it with one variable, not a code
 * change. Only the literal `"0"` turns it off; unset and any other value leave it
 * on.
 */
export { commandWordExemptionEnabled };

/**
 * Whether the command is provably inert on its command words alone (see the
 * module doc). `false` means "not proved", which is today's path: the caller
 * keeps the bound, the trigger and the grammar exactly as they are.
 */
export function isCommandWordExempt(command: string): boolean {
  if (!commandWordExemptionEnabled()) return false;
  // #2390 R8 — the predicate declines a command past the classifier's own size
  // bound. Such a command takes today's path (the bound refuses it as `too-large`
  // before the grammar is reached), so the exemption never becomes a way round the
  // bound, and the word walk never runs over an input the guard treats as hostile.
  if (command.length > MERGE_COMMAND_SIZE_BOUND) return false;
  // #2390 R4 — a git alias/helper body is a command line git hands to a shell.
  if (GIT_HELPER.test(command)) return false;
  // A `$((` arithmetic expansion is mis-segmented by the shared lexer (see
  // ARITHMETIC): the command is not refused for it, but it is not excusable on
  // words either, because the word list is not the command's real words.
  if (ARITHMETIC.test(command)) return false;
  // R5 — a quoted, escaped or expanded command word is not literally readable.
  if (hasQuotedCommandWord(command)) return false;
  if (unreadableShape(command)) return false;
  const cmds = simpleCommands(command);
  if (cmds.length === 0) return false;
  // The raw text of the same simple commands, for the one question the stripped
  // word list cannot answer: was this word quoted to a wrapper? A command the
  // lexer opened as a `$(…)` body has no raw segment of its own, so the wrapper
  // question is not asked of it (its words still face every rule below).
  const raws = rawSegments(command);
  for (const [i, words] of cmds.entries()) {
    if (words.length === 0) return false;
    // `rawSegments` splits on the same unquoted separators `simpleCommands` does, so
    // the two lists line up; the empty flushes are what keeps the index aligned.
    const raw = raws[i] ?? "";
    const { argv, split } = unwrap(words);
    // `env -S STRING` re-splits its payload into a command line bash would exec;
    // its words are not visible here, so the command is not proved inert.
    if (split !== undefined) return false;
    const head = argv[0];
    // R5: a command word the guard cannot read literally is not excusable, and a
    // command with no readable word at all is not a command.
    if (head === undefined || /[$`'"\\]/.test(head)) return false;
    if (PATH_HEAD.test(head)) return false;
    // A wrapper that RUNS one of its own arguments (`nohup 'gh pr merge 1'`) or
    // hides a quoted word behind the command word (`env 'gh' pr merge 1`) is not
    // excusable on the words the lexer shows.
    if (wrapperDenies(raw)) return false;
    // THE PAIR — asked BEFORE the `gh` non-landing exemption below (#2390 fix wave).
    // A segment that hands one of its words to a shell or an interpreter as code is
    // never excused, whatever word stands in command position: the payload is one
    // quoted word and the guard cannot tell a tool's own `-c` from a shell hand-off.
    // Asked before `deniedHead` because an interpreter whose file run that predicate
    // excuses (`python3 scripts/merge.py`) is still refused here the moment a code
    // flag sits in the same segment; asked before the `gh` exemption because a
    // non-landing pair must not be a way round it either — `gh pr comment 5 -e"…"`
    // with a shell word in its body is the same run as `echo ok sh -c '…'`.
    // The same call also denies a LAUNCHING word in any position whose segment
    // carries a payload-shaped word (`strace -f ssh host 'gh pr merge 1'`).
    if (segmentRunsCode(words, argv, raw)) return false;
    // #2390 R12b — a `gh` command whose subcommand pair cannot land a PR is exempt
    // whatever its arguments spell: the merge word is prose in a comment body, a
    // label or a workflow file name, and reading those words as command words is
    // what held `gh pr comment 5 --body "please merge"`. `gh pr merge` and any pair
    // the list does not name keep their hold, so this releases reads and
    // non-landing writes only — and a chain is still judged segment by segment, so
    // (`gh pr comment 5; gh pr merge 1`) meets its match in the next one.
    if (head.toLowerCase() === "gh" && !ghCreationCarriesBody(argv) && ghPairIsNonLanding(argv))
      continue;
    // A shell or interpreter in command position is refused here, and every other
    // denied word is refused wherever it sits (below).
    if (deniedHead(head, words)) return false;
    for (const w of words) {
      if (ASSIGNMENT.test(w) || REDIRECT_WORD.test(w)) return false;
      if (deniedWord(w)) return false;
    }
    // A here-string is a body the command reads; only a shell or interpreter reads
    // one as code, and the pair above already refused that case.
    if (CODE_TAKEN_HEADS.has(wordKey(head)) && /<<</.test(words.join(" "))) return false;
    if (deniedPackageVerb(words)) return false;
  }
  return true;
}

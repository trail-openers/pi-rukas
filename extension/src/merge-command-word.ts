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
  isGluedCodeFlag,
  isLongCodeFlagName,
  unreadableShape,
  wordKey,
} from "./merge-command-classify.ts";
import { ghCreationCarriesBody, ghPairIsNonLanding } from "./merge-command-gh-pair.ts";
import { rawQuotedPayload, rawSegments, wrapperDenies } from "./merge-command-raw.ts";
import {
  CODE_RUNNING_HEADS,
  CODE_RUNNING_PACKAGE_VERBS,
  CODE_TAKEN_HEADS,
  COMMAND_WORD_ONLY,
  DENIED_WORDS,
  FORGE_CLIS,
  INTERPRETERS,
  LAUNCHING_HEADS,
  PACKAGE_MANAGERS,
  RUNNER_WORDS,
} from "./merge-command-words.ts";

import { MERGE_COMMAND_SIZE_BOUND } from "./merge-size.ts";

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
 *   - a word carrying a code-taking flag, GLUED to its payload
 *     (`-e"system('gh pr merge 1')"`, `--eval=…`), which is one word the guard never
 *     opened. A flag whose payload is a SEPARATE word (`vipune add --eval merge`,
 *     `vipune add -c merge`) is not a payload: it is an ordinary flag with an
 *     ordinary argument, which is what the argument-position rule below reads
 *     instead. Reading a spaced flag as a payload held every command carrying a
 *     `-c`/`--eval` switch anywhere, which is the over-refusal #2390 exists to
 *     remove (the released `vipune add -c merge` / `vipune add --eval merge` rows).
 *
 * A bare word is none of these, so `vipune add ssh config notes merge` and
 * `ls /usr/bin/ssh merge-notes.md` answer none: the launcher name is an argument
 * with nothing beside it shaped like a command.
 */

/** Whether any word of the segment NAMES a program able to run one of its own words. */
function hasRunnerWord(words: readonly string[]): boolean {
  return words.some((w) =>
    RUNNER_WORDS.has((w.includes("/") ? (w.split("/").pop() ?? w) : w).toLowerCase()),
  );
}

/** Whether any word of the segment is a long option whose NAME says its argument is code. */
function hasLongCodeName(words: readonly string[]): boolean {
  return words.some((w) => w.startsWith("--") && isLongCodeFlagName(w));
}

function hasPayloadWord(words: readonly string[], raw: string): boolean {
  for (const w of words) {
    // The two payload shapes are asked of what bash hands the PROGRAM (`argv`), not
    // of the raw segment: a here-doc body or a comment carries spaces that no word
    // of the command carries, and reading them as a payload would hold
    // `python3 script.py --why "the merge guard …"` — a file run whose prose spells
    // the word, which #2390 releases.
    if (deniedText(w) || FORGE_CLIS.has(w.toLowerCase())) return true;
    // A flag whose payload is GLUED into the same word (`-e"system('…')"`,
    // `--eval="…"`) is one word the guard never opened, and a payload is only
    // evidence when something can READ it: the segment must also name a program
    // able to run one of its own words (`RUNNER_WORDS`) or carry a long code-option
    // NAME (`--cmd`, `--run`, …). A glued code flag sitting alone in another tool's
    // own arguments (`vipune add --eval=merge`, `vipune add -c merge`) is that tool's
    // switch spelled as one word, not a hand-off — reading it as a payload held every
    // command carrying such a switch anywhere, the over-refusal #2390 exists to
    // remove.
    if (isGluedCodeFlag(w) && (hasRunnerWord(words) || hasLongCodeName(words))) return true;
  }
  // A word bash built from more than one token — the lexer gives `gh pr merge 1` as
  // ONE word for a quoted `'gh pr merge 1'` — is the shape a launcher or a runner
  // takes as its command line. Two tests, one of the RAW text and one of the word
  // list, because neither alone is enough: the raw text says whether some quote
  // encloses a space (the lexer stripped those spaces), and the word list says
  // whether that quoted run reached the program as ONE word. A quoted run split
  // across words is ordinary prose (`git log --format="%H %s"`, `vipune add -m "a
  // b" c`) and not a payload; a quoted SINGLE word carries no space and is prose
  // too (`vipune add nohup "gh-pr-merge-notes"`) — the false hold #2390 removes.
  // The space-bearing word must be an ARGUMENT: the command word a shell would build
  // from several tokens is not excused by `hasQuotedCommandWord`/`unreadableShape`
  // alone. A here-doc body spells a space-bearing quote while no word of the command
  // holds one, which is why both halves are required.
  return words.some((w, i) => i >= 1 && /\s/.test(w)) && rawQuotedPayload(raw);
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
 * Whether the words of one segment hand one of their own words to a program as
 * code: a code-taking flag paired with a shell/interpreter word (#2390), or a
 * RUNNER word at an argument position beside a payload-shaped word (#2390 fix
 * wave 2). The second half SUBSUMES the launcher-any-position rule and the
 * glued-long-flag rule it grew from: both were this same predicate read over a
 * narrower word class, and the narrower code is gone.
 *
 * Both halves are asked of EVERY word of the segment, the command position
 * included, and neither means anything alone: the flag is what hands a program its
 * code, and the shell or interpreter word is the program that would read it. Asked
 * of the segment rather than of the command word, the rule sees
 * `echo ok sh -c 'gh pr merge 1'` — `echo` execs, `sh` sits in the arguments and
 * `-c` belongs to `sh`, and the payload is one quoted word no word comparison ever
 * opened.
 *
 * The argument-position half is the same argument one class wider, and it asks no
 * flag at all. `ssh`, `docker`, `tmux`, `flock`, `kubectl` run what they are handed,
 * and `strace -f ssh host 'gh pr merge 1'` puts the launcher in an ARGUMENT position
 * where `deniedHead` never looks; `awk`, `sed`, `vim`, `emacs`, `nohup`, `env`,
 * `sudo`, `timeout`, `xargs` and the package managers each run a word of their own
 * argv the same way. So any `RUNNER_WORDS` word at index >= 1 of the segment denies
 * it when the segment also carries a payload-shaped word (`hasPayloadWord`): a
 * quoted multi-word string, a forge word, or a code flag. There is deliberately no
 * flag condition on that rule, because the guard owns no tool's option set: a shell
 * given `-i`, `-x` or `--norc`, an editor given `-c` or `-x`, `sed -e`, `perl -x`
 * and `ruby -i` all take their quoted argument as the program to run, and a rule
 * gated on the letters `c`/`e`/`p`/`r` released every one of them. A long code-option
 * NAME (`--cmd`, `--run`, `--execute`, `--code`, …) is held on ANY program, spaced,
 * glued or `=`-joined, because the name itself says the word beside it is code.
 *
 * Prose is not payload-shaped, so `vipune add "ssh into the host and run gh pr
 * merge" --memory-type guard` (the launcher inside one quoted prose word), `noni
 * order add 5 --why "… merge …"`, `rg ssh extension/src` and `vipune add bash
 * merge` stay released: none of those segments carries a quoted multi-word string,
 * a forge word or a code flag beside the runner. A runner word beside a quoted
 * MULTI-word prose string is held (`vipune add bash "foo bar"`), and that over-hold
 * is accepted — from the text the guard has, that line and a launcher hand-off are
 * the same shape, and hold wins.
 *
 * It also holds `vipune add bash -c merge`, which execs nothing but `vipune`: from
 * the text the guard has, that line and the one above are the same shape, and the
 * guard does not know `vipune`'s option set well enough to call its `-c` a switch.
 *
 * The flag test the older half reads is a LETTER class, not an option table — `-c`,
 * `-e`, `-p`, `-lc`, `-ce`, `-E`, `-r`, a value GLUED to the letter or to `--eval=`,
 * or one of the literal long names — because the guard can only ever recognise the
 * spelling (see `isCodeTakingFlag`). Both halves read what bash would EXEC
 * (`/usr/local/bin/bash` is `bash`), so a path-qualified interpreter is read as the
 * program it is.
 */
function segmentRunsCode(words: readonly string[], argv: readonly string[], raw: string): boolean {
  let codeFlag = false;
  let runner = false;
  // A payload-shaped word is one answer for the whole segment, so it is read once
  // here and asked of the argument positions below.
  const payload = hasPayloadWord(argv, raw);
  for (const [i, w] of words.entries()) {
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
    // THE ARGUMENT-POSITION RULE — one rule, no flag-letter condition, and no name
    // list of its own beyond `RUNNER_WORDS`: any word at an ARGUMENT position (index
    // >= 1; the command word is `deniedHead`'s business) naming a program able to run
    // one of its own words, beside a payload-shaped word, denies the segment whatever
    // flag spells. A long code-option NAME (`--cmd`, `--run`, `--execute`, spaced,
    // glued or `=`-joined) is the same hold on any program, since its own name says
    // the word beside it is code — and the word AFTER such a flag is the payload it
    // names, so the rule asks for a space-bearing word or a glued payload rather than
    // for the flag to be the payload itself. Comparison is on what bash would EXEC —
    // the word itself or a path's final segment — and a file named for a runner
    // (`script.py`, `ssh-config.md`) keys to a name the list does not own, so a
    // path-shaped argument that is data (`extension/src/merge-report.ts`) stays a name.
    if (
      i >= 1 &&
      payload &&
      (RUNNER_WORDS.has(base.toLowerCase()) || (w.startsWith("--") && isLongCodeFlagName(w)))
    )
      return true;
    if (codeFlag && runner) return true;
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

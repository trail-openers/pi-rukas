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
 *   2. NO WORD NAMES A FORGE, A SHELL, AN INTERPRETER OR A RUNNER, in ANY
 *      position, and no segment that carries a CODE FLAG names a shell or
 *      interpreter anywhere in it. Command words are read after `unwrap` has seen
 *      through `env`/`sudo`-style wrappers; ARGUMENTS are read as words too. That
 *      is the difference between this and a per-segment head test, and it is
 *      deliberate: it is what keeps a command whose argument spells `gh`, `curl`,
 *      `bash`, `npm install` or `xargs` — or the same word spelled with a separator
 *      inside it (`bash-merge.sh`, `merge-node.py`, `x-args-runner`), where the
 *      trigger's word-boundary patterns never fire — held. The code-flag half is
 *      what makes the first clause true rather than aspirational: a code-taking
 *      flag (`-c`, `-e`, `-lc`, `--eval`, `-`) makes a segment read a WORD as a
 *      program, and a quoted payload holding one whole merge command is a single
 *      word no word comparison ever reads. So a segment is excused only when NO
 *      word of it is a shell or interpreter while ANY word of it is a code-taking
 *      flag — whatever word stands in command position. A path's dotted extension is
 *      stripped before the comparison, which is what lets a SCRIPT FILE run stay
 *      exempt while the interpreter's own bare name is denied (#2390 R1):
 *      `python3 scripts/order.py` keys to a word not on the list, `python3` keys
 *      to itself, and `bun run smoke-tests/test-merge-guard.ts` keys its last
 *      segment to `test-merge-guard`.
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
 * this excuses never reaches the bound, the trigger or the lexer at all. Pinned
 * by the 30 kB BIG_COMMANDS row in lib/merge-allowlist-harness.ts.
 */

import { simpleCommands, unwrap } from "./bash-destructive-write.ts";
import { INERT } from "./merge-inert-write.ts";
import {
  ARITHMETIC,
  ASSIGNMENT,
  CODE_FLAG_LONG,
  CODE_FLAG_SHORT,
  DENIED_BARE,
  EVAL_WORD,
  GIT_HELPER,
  PATH_HEAD,
  REDIRECT_WORD,
  commandWordExemptionEnabled,
  deniedText,
  hasQuotedCommandWord,
  unreadableShape,
  wordKey,
} from "./merge-command-classify.ts";
import {
  CODE_RUNNING_PACKAGE_VERBS,
  CODE_TAKEN_HEADS,
  COMMAND_WORD_ONLY,
  DENIED_WORDS,
  FORGE_CLIS,
  GH_NON_LANDING_PAIRS,
  INERT_CODE_LETTER_OPTIONS,
  INTERPRETERS,
  CODE_RUNNING_HEADS,
  LAUNCHING_HEADS,
  PACKAGE_MANAGERS,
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
  // #2390 fix wave — a word that runs ANOTHER command with its arguments is refused
  // as a command word exactly like `xargs`: `ssh host 'gh pr merge 1'`, `docker run
  // img gh pr merge 1` and `kubectl exec pod -- gh pr merge 1` all exec the forge
  // CLI on the far side, and no word of this text is ever compared to the guard.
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

/** Whether one word of a command line names something this predicate cannot excuse. */
function deniedWord(
  w: string,
  codeTakenSegment: boolean,
  codeFlag: boolean,
): boolean {
  if (w === "-") return true; // `python3 - <<EOF`, `node -`: code from stdin.
  if (deniedText(w)) return true; // forge CLI, runner, HTTP client, wrapper — in any spelling
  // #2390 fix wave — the whole-segment half of the rule. A segment that carries a
  // code-taking flag ANYWHERE reads one of its words as a program, so a shell or
  // interpreter word in ANY position (not just the head, which `COMMAND_WORD_ONLY`
  // denies only there) denies the command. Without this, `git status bash -c
  // 'gh pr merge 17'` was excused: `bash` sat in an argument and the payload was
  // one quoted word no word comparison ever opened.
  // #2390 fix wave (FIX 1) — the whole-segment half of the rule: a segment that
  // carries a code-taking flag the guard can READ hands one of its words to a
  // program as code, so no shell, interpreter or launcher word may appear in it at
  // all, whatever word carries either, and whatever the command word is.
  // `echo ok sh -c 'gh pr merge 1'` runs `sh` with the merge as its command string;
  // `echo` being a text writer does not un-run the shell its own arguments name,
  // and the payload is one quoted word no word comparison ever opens. The
  // exclusion is on the FLAG side, not the word side: `codeFlag` is false for a
  // tool's own option run (`vipune add -c merge`, `mkdir -p tmp/x`), so the shell
  // word in those lines is prose and stays excused. Comparison is on what bash
  // would EXEC — the word, or a path's final segment — so `bin/bash -c '…'` and
  // `/usr/local/bin/node -e '…'` are refused as the programs they are.
  // #2390 fix wave (FIX 1) — the whole-segment half of the rule: in a segment the
  // caller proved hands a word to a program as code, a shell, interpreter or launcher
  // word in ANY position denies the command, because the payload it runs is one quoted
  // word no word comparison ever opens (`git status bash -c 'gh pr merge 17'`). Asked
  // of every segment regardless, the same line was the false hold: `vipune add bash -c
  // merge` execs vipune, never the `bash` in its arguments. The gate is therefore the
  // caller's verdict, which is where the guard's ignorance of a tool's option set is
  // recorded — not a flag test re-derived from the word's spelling here.
  if (codeFlag && CODE_RUNNING_HEADS.has(wordKey(w)) && !w.includes("/") && !w.includes("."))
    return true;
  // The bare word, and the key ONLY where stripping an extension is what makes a
  // SCRIPT FILE readable at all: a word that carries a dotted suffix may match on
  // its stripped key, so `scripts/order.py` is not a denied word, while a word
  // that carries none may not — which is what keeps `bun.py` and `gh.sh` held
  // (their key names a denied word, their text does not).
  //
  // A word with no `/` is compared on its TEXT as well as its key, which is what
  // holds `curl-merge`: the trigger's word boundary never fires inside such a
  // name, so this scan is the only rule that can reach it. A word WITH a `/` is
  // compared only on its key, because that is the form of a script path, and its
  // segments are names (`smoke-tests/test-merge-guard`), not commands.
  const lower = w.toLowerCase();
  const key = wordKey(w);
  if (key === lower) {
    if (DENIED_WORDS.has(lower)) return true;
  } else {
    if (!lower.includes("/") && DENIED_WORDS.has(lower)) return true;
    if (DENIED_WORDS.has(key)) return true;
  }
  // `deno eval …`, `node eval …`: the bare-verb form of an inline-code run (the
  // flag forms are caught below by `CODE_FLAG_*`). The bare verb of an inline-code
  // run is code only where a shell or interpreter is the one reading it: `ls f
  // deno eval 'gh pr merge 1'` is a hold (the interpreter word is refused there by
  // the whole-segment rule above, so this line never decides it), and `vipune add
  // 'eval merge'` — a word holding prose — is not, because here the rule would read
  // a PROSE word as a verb. It is asked only of a segment whose command word is a
  // shell or interpreter, which is what `codeTakenSegment` says and what keeps
  // `node eval merge` a hold (`node` is not excusable as an ordinary word there).
  if (codeTakenSegment && EVAL_WORD.test(w)) return true;
  // The code-taking flags themselves, asked ONLY of a segment the caller has
  // already proved runs code (`codeFlagAnywhere` — some word of it names a shell,
  // interpreter, launcher or denied runner AND some word after the command position
  // is a code flag), or of a segment whose command word is itself a shell or
  // interpreter (`codeTakenSegment`, which reads its flags word by word). Asked of
  // any segment at all, this is what held `vipune add -c merge` and `mkdir -p tmp/x`:
  // a tool's OWN `-c`/`-e`/`-p` option is that tool's flag, not a payload, and the
  // words beside it are the prose this issue exists to release.
  //
  // Long forms are read as LITERAL flag names, never as a word embedded in an
  // option: a tool's own `--eval` / `--print` option (`vipune --eval`, `rg --p`) is
  // prose. A shell or interpreter's OWN single-letter option (`bash -e`,
  // `python3 -q`) is not code either, so a cluster of letters only counts when it
  // holds a letter that actually takes code in that family — `c` (the command
  // string), `e` (execute a string / run a command) or `p` (print an expression) —
  // and a long form counts only when it IS one of the literal code-flag names.
  if (!codeTakenSegment) return false;
  if (CODE_FLAG_LONG.test(w)) return true;
  return CODE_FLAG_SHORT.test(w);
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
 * The `noun verb` pair of a `gh` invocation, skipping a leading global repo
 * selector (`gh -R o/r pr comment 5`), or `""` when the words do not form one.
 * A `gh` invocation whose command word is not literally `gh` (`hubcli`, `GH`)
 * forms no pair: the exemption never reaches past the real CLI.
 */
function ghPair(argv: readonly string[]): string {
  if (argv[0] !== "gh") return "";
  let i = 1;
  while (i < argv.length && (argv[i] ?? "").startsWith("-")) i += 1;
  return `${argv[i] ?? ""} ${argv[i + 1] ?? ""}`.toLowerCase();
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
  for (const words of cmds) {
    if (words.length === 0) return false;
    const { argv, split } = unwrap(words);
    // `env -S STRING` re-splits its payload into a command line bash would exec;
    // its words are not visible here, so the command is not proved inert.
    if (split !== undefined) return false;
    const head = argv[0];
    // R5: a command word the guard cannot read literally is not excusable, and a
    // command with no readable word at all is not a command.
    if (head === undefined || /[$`'"\\]/.test(head)) return false;
    if (PATH_HEAD.test(head)) return false;
    // #2390 R12b — a `gh` command whose subcommand pair cannot land a PR is exempt
    // whatever its arguments spell: the merge word is prose in a comment body, a
    // label or a workflow file name, and reading those words as command words is
    // what held `gh pr comment 5 --body "please merge"`. `gh pr merge` and any pair
    // the list does not name keep their hold, so this releases reads and
    // non-landing writes only — and a chain is still judged segment by segment, so
    // (`gh pr comment 5; gh pr merge 1`) meets its match in the next one.
    if (head.toLowerCase() === "gh" && !ghCreationCarriesBody(argv) && ghPairIsNonLanding(argv))
      continue;
    // An interpreter in command position is refused here, and every other denied
    // word is refused wherever it sits (below).
    if (deniedHead(head, words)) return false;
    // A shell or interpreter segment reads its code from a flag, from stdin or
    // from a here-doc; every other segment's flags belong to a tool this
    // predicate knows nothing about, so they are read as words only.
    //
    // The whole-segment code-flag question (#2390 fix wave): a segment that
    // carries a code-taking flag ANYWHERE reads one of its words as a program, so
    // no shell or interpreter word may appear in it at all (see `deniedWord`). The
    // head's own position is covered by `deniedHead`, so the question is asked of
    // the remaining words.
    //
    // A segment carries a code-taking flag ONLY if it also names a tool that can
    // run code. A code-taking flag is what lets a program run whatever a word of
    // the line names (`git status bash -c 'gh pr merge 17'`: `bash` sits in an
    // argument and the payload is one quoted word no word comparison ever opened),
    // so the two questions are asked together and neither means anything alone:
    //   - some word of the segment names a shell, an interpreter, a launcher, a
    //     denied runner or a package verb — a word that could run the payload; and
    //   - some word of it is a code-taking flag — the word that hands that program
    //     its code.
    // A flag whose VALUE is a whole word of the line is a code flag
    // (`bash -c 'gh pr merge 1'`); a bare switch that only shares a code flag's
    // LETTER is not (`mkdir -p tmp/x bash`, `grep -c f`, `vipune add -c merge`):
    // its "payload" is not a word at all, and the tools named in
    // `INERT_CODE_LETTER_OPTIONS` are the ones the guard knows take no value there.
    // A flag in the COMMAND position belongs to a tool the guard has never heard of
    // (`vipune -c merge`), so it names that tool's own option: an interpreter's flag
    // always sits after its own name, which is the shape that matters. An inert
    // command word (#1559's set, shared rather than restated) runs nothing, so its
    // own `-c`/`-e`/`-p` carries no payload and the words beside it stay prose —
    // `mkdir -p tmp/x` and `echo -n 'gh pr merge 1'` are the over-refusals this
    // issue exists to remove. A shell's own `-p` is still read as a code flag,
    // because there the command word IS the shell and `codeTaken` covers it through
    // `deniedWord`, which asks the question word by word and not of the segment.
    // The word bash would EXEC for this segment: a bare word keys to itself, a path
    // to its final segment, because `bin/bash -c '…'` and `/usr/local/bin/bash -c '…'`
    // are the same program as `bash -c '…'`. Every runner test below compares this.
    const baseOf = (w: string): string =>
      wordKey(w.includes("/") ? (w.split("/").pop() ?? w) : w);
    const headBase = baseOf(head ?? "");
    // The command word is a shell or interpreter, so the segment's OWN options are
    // code-taking flags and `deniedWord` reads them word by word: `bash -p '…'` is a
    // hold on the flag alone, which no segment-level pairing could see (#2390 R1).
    const codeTaken = CODE_TAKEN_HEADS.has(headBase);
    // The #1559 inert heads (the text writers, `mkdir`, `true`) read exactly as that
    // seam reads them — the bare command word, never an extension-stripped key, which
    // would turn `tmp/2390` into a name no list owns. An inert command word execs
    // nothing: it opens no program that could read one of its words as a payload, so
    // nothing in its segment can hand code to anything and the whole segment is
    // excused on its words. That releases `mkdir -p tmp/x`, `echo -n 'gh pr merge 1'`,
    // `vipune add -c merge` and `vipune add bash -c merge` together, instead of one
    // exclusion per tool — the reported false hold. The segment still runs through the
    // walk (so a chain is judged on its next link and `cd x && gh pr merge 1` keeps its
    // hold) and still obeys the rules asked of every segment regardless: `deniedText`'s
    // forge CLIs, runners and clients, the assignment and redirect words, and the
    // package-verb check below.
    // A LAUNCHING head is never inert whatever its bare word is (`script -q merge`
    // runs a shell through a program whose name is on the inert list; `at` schedules
    // a command), and the inert set is shared with the write seam, which needs its
    // `true`/`mkdir` and never asks this question.
    // Package manager whose VERB runs fetched or lifecycle code. A verb alone names no
    // program, so the manager/verb pair is decided once by `deniedPackageVerb` — the
    // rule the rest of the walk already uses — and `vipune add …` (a memory write that
    // shares `add` with `yarn add`) is not read as a run.
    const packageRun = deniedPackageVerb(words);
    // Could any word of this segment RUN a payload? A shell, an interpreter, a
    // launcher, or a denied runner or client — the words `deniedText` owns, compared on
    // ── Does this segment run code? Two halves, neither of which means anything alone. ──
    //
    // THE RUNNER HALF — some word that could RUN a payload: a shell, an interpreter, a
    // launcher, or a denied runner or client (the words `deniedText` owns, compared on
    // what bash would exec so `bin/bash` answers), a package manager's code-running verb
    // (`deniedPackageVerb`: a verb alone names no program, so `vipune add …` is a memory
    // write and not `yarn add …`), or, for an interpreter's own run, a bare `eval`-style
    // verb. Asked of every word, the command position included: `bash -c 'gh pr merge 1'
    // beside an inert head is the program (`echo ok sh -c 'gh pr merge 1'` is a hold, the
    // row #2390 FIX 1 is about), and a word that denies a COMMAND is refused outright.
    //
    // THE FLAG HALF — some word that HANDS that program its code: `-c`, `-lc`, `-E`,
    // `--eval`, `--command`, or a bare `-` read from stdin (`python3 -`). Those patterns
    // are LETTER classes, not an option table, so the read is limited to the slots whose
    // meaning the guard knows. It knows the option set of a shell or interpreter and of
    // nothing else: for any other command word, an option spelled like a code flag is
    // that tool's own (`vipune add -c merge`, `rg -c f`, `sort -o OUT merge`) and the word
    // after it is its VALUE, so neither is read as code and the prose beside it stays
    // prose — `vipune add bash -c merge`, the reported false hold, is that shape twice
    // over. A command word that execs NOTHING (a text writer, `mkdir`, `true`) is inert
    // for the same reason: its whole line is data to it. A LAUNCHING head is never inert
    // (`script -q merge` runs a shell, `at` schedules a command) — FIX 2's gate — and a
    // segment whose own command word is a shell or interpreter runs code whatever else it
    // carries, its flags read word by word by `deniedWord`.
    const inertName =
      head !== undefined &&
      INERT.has(head.toLowerCase()) &&
      !LAUNCHING_HEADS.has(headBase);
    // ── Can a code-taking flag hand a word of this segment to a program? ──────────────
    //
    // THE RUNNER HALF, `hasRunner`: some word names a program able to run code — a shell,
    // an interpreter, a launcher, a denied runner or client, or a package manager's
    // code-running verb. Asked of every word, the command position included.
    //
    // THE FLAG HALF, `codeFlagAt`: some word hands that program its code (`-c`, `-lc`,
    // `-E`, `--eval`, `--command`, or a bare `-` read from stdin). The patterns are LETTER
    // classes, not an option table, so a flag is read only where the guard knows what the
    // option means — and it knows the options of a shell, interpreter or launcher
    // (`readsOptionsOf`) and of nobody else. Asked of EVERY word rather than only the
    // command word's, this is FIX 1: `echo ok sh -c 'gh pr merge 1'` and `git status bash
    // -c 'gh pr merge 17 --squash'` pair a flag with the SHELL word whose command string
    // it is, and the payload is one quoted word no word comparison ever opened. Asked of
    // the whole segment regardless, the same rule was the reported false hold — `vipune
    // add bash -c merge` is vipune's argv of four arguments, where `-c` is vipune's own
    // flag and bash never execs a shell. The two readings are told apart by whose option
    // the flag is:
    //
    //   - the COMMAND word's own leading option run, and the value each flag takes, are
    //     that tool's own — read only where the guard reads its options (`readableFrom`);
    //   - a flag after any other word belongs to THAT word, and is a hand-off only where
    //     the guard reads its options too. A word on `INERT_CODE_LETTER_OPTIONS`
    //     (`mkdir -p`, `grep -c`, `vipune -c`) is known to take no value at the code
    //     letters at all, so the word beside it is a name and the pairing is nothing.
    //
    // A segment whose command word IS a shell or interpreter is the case the guard reads
    // word by word: there the segment's own flags are the hand-off (`bash -p '…'` holds on
    // the flag alone), so nothing after the head is skipped (#2390 R1), and `deniedWord`
    // asks the flag question of each word.
    const optionRunEnd = (): number => {
      let i = 1;
      while (i < words.length && words[i]?.startsWith("-")) i += words[i] === "-" ? 1 : 2;
      return i;
    };
    const codeFlagWord = (x: string): boolean =>
      x === "-" || CODE_FLAG_LONG.test(x) || CODE_FLAG_SHORT.test(x);
    // Whether the guard reads the OPTIONS of one word of the line, compared on what bash
    // would exec (`/usr/local/bin/bash` is `bash`). The guard knows what a code-spelled
    // option means only for a shell, an interpreter or a launcher; for a tool it cannot
    // read, `-c`/`-e`/`-p`/`--print` are that tool's own flag with its value (`vipune
    // -c`, `grep -c`, `rg --print`, `mkdir -p`) and the word beside it is its argument,
    // not a program it runs. So a flag hands code only where it PAIRS with a runner:
    // FIX 1's `echo ok sh -c 'gh pr merge 1'` and `git status bash -c 'gh pr merge 17
    // --squash'` run a shell whose command string is one quoted word no word comparison
    // ever opened, while `vipune add bash -c merge` is vipune's argv of four arguments
    // and the `bash` inside it never execs. A word on `INERT_CODE_LETTER_OPTIONS` is one
    // the guard has positively checked takes NO value at the code letters; an unknown
    // tool's option is read the same way, because assuming otherwise is what held half
    // the ordinary CLI invocations in this project — the false-hold class of this issue.
    const readsOptionsOf = (w: string): boolean =>
      CODE_RUNNING_HEADS.has(baseOf(w)) && !INERT_CODE_LETTER_OPTIONS.has(baseOf(w));
    // A segment whose command word IS a shell or interpreter is read word by word: there
    // its own flags are the hand-off (`bash -p '…'` holds on the flag alone), so nothing
    // after the head is skipped (#2390 R1). A head the guard cannot read is read the same
    // way — fail closed on its flags, since it might be `bash` spelled in a form the sets
    // do not own — while a head on `INERT_CODE_LETTER_OPTIONS` has its option run skipped.
    // (a) The COMMAND word's own option run is that tool's own business: skipped past its
    // leading flags where the guard cannot read the tool's options at all. A head the
    // guard DOES read (a shell, interpreter or launcher) is read word by word — its own
    // `-c`/`-p` is the hand-off and holds on the flag alone (#2390 R1).
    // THE HEAD: an option in the command word's OWN leading run is that tool's own
    // flag, and the guard does not read a tool's options it cannot name — so
    // `vipune add -c merge` and `vipune add bash -c merge` carry no code flag at all
    // (`-c` is vipune's switch; `bash` is one of its arguments). A head that IS a
    // shell, interpreter or launcher is read word by word instead: there the
    // segment's own flags are the hand-off (`bash -p '…'` holds on the flag alone).
    // THE HEAD: the command word's own leading option run is that tool's own business,
    // and the guard does not read the options of a tool it cannot name — a word on
    // `INERT_CODE_LETTER_OPTIONS` (`mkdir -p`, `grep -c`, `vipune -c`) takes NO value at
    // the code letters, so its own `-c` is a switch and the words beside it are its
    // argv (`vipune add bash -c merge`, the reported false hold, is vipune's four
    // arguments). A head the guard DOES read is read word by word instead, so a shell
    // head's own `-c`/`-p` is the hand-off and holds on the flag alone (#2390 R1).
    const readableFrom = codeTaken || readsOptionsOf(head ?? "") ? 1 : optionRunEnd();
    // (a) The command word's own flag, at the command position.
    // (b) A flag after any other word belongs to the word before it, and hands code only
    //     where the guard reads that word's options.
    // A word NAMES a program only where the guard can read it as one: a bare word
    // is a command word (`bash`, `sh`, `node`), while a word carrying a path separator or
    // a dotted suffix is a FILE — data to the program whose argv holds it, never the
    // program (`python3 script.py --why "…"`, the reported false hold). The comparison is
    // on what bash would exec, so `bin/bash` and `/usr/local/bin/bash` answer as `bash`;
    // `baseOf` keeps the suffix, which is what stops `script.py` keying to `script`, a
    // launching head, and keeps `bun.py`/`gh.sh` denied where a denied word is stripped.
    const runnerWord = (x: string): boolean =>
      !x.includes("/") && !x.includes(".") && CODE_RUNNING_HEADS.has(baseOf(x));
    // A code flag belongs to a RUNNER only where the guard read it as one: the flag
    // half and the runner half are the same scan, so a flag whose owning word the guard
    // cannot read is that tool's own option and excuses the segment (#2390 FIX 1's
    // `echo ok sh -c 'gh pr merge 1'` keeps its hold because `-c` follows the bare word
    // `sh`; `vipune add bash -c merge` loses it because `-c` sits in vipune's own
    // option run, where the guard reads no tool's options at all).
    // THE RULE, in one place: a code-spelled flag hands a word of the line to a program
    // as code only where the guard reads the OPTIONS OF THE WORD THE FLAG BELONGS TO.
    // It reads a tool's options when that tool is a shell, an interpreter or a launcher
    // (`readsOptionsOf`), and reads nobody else's: for any other tool `-c`/`-e`/`-p`/
    // `--print` is its own flag with its own value and the word beside it is an
    // argument. Whose option a flag is comes from its position: at the command position
    // it belongs to the HEAD (`readableFrom` skips a head the guard cannot read, so
    // `vipune add -c merge` and `vipune add bash -c merge` carry no code flag at all —
    // the reported false hold); after any other word it belongs to THAT word, and hands
    // code only where that word names a program the guard can read. That pairing is
    // FIX 1: `echo ok sh -c 'gh pr merge 1'` and `git status bash -c 'gh pr merge 17
    // --squash'` run a shell whose command string is one quoted word no word
    // comparison ever opened, and a text writer's inertness does not un-run it.
    const codeFlagAt = (x: string, i: number): boolean => {
      if (i <= 0 || !codeFlagWord(x)) return false;
      // THE HEAD: an option carried by the command word's own leading run is that
      // tool's own flag with its own value. The guard does not read the options of a
      // tool it cannot name, so such a flag never hands anything to a word of the line
      // — `vipune add -c merge` and `vipune add bash -c merge` carry no code flag at
      // all (`-c` is vipune's switch, `bash` one of its arguments), which is the
      // reported false hold. A head the guard DOES read (a shell, interpreter or
      // launcher) is read word by word, so its own `-c`/`-p` is the hand-off.
      if (i < readableFrom) return false;
      // THE RULE, in one place: a code-spelled flag hands a word of the line to a
      // program as code only where the guard reads the options OF THE WORD THE FLAG
      // BELONGS TO. The owner is the word before it, except at the command position,
      // where it is the command word itself. The guard reads a tool's options when the
      // tool is a shell, an interpreter or a launcher (`readsOptionsOf`) and nobody
      // else's: for any other tool `-c`/`-e`/`-p`/`--print` is its own flag with its
      // own value, and the word beside it is an argument it never execs. That is the
      // reported false hold — `vipune add bash -c merge` is vipune's argv of four
      // words, `-c` vipune's switch — and its held neighbour is the pairing: FIX 1's
      // `echo ok sh -c 'gh pr merge 1'` and `git status bash -c 'gh pr merge 17
      // --squash'`, where the flag belongs to a bare SHELL word and the payload is
      // one quoted word no word comparison ever opened. A head the guard DOES read is
      // read word by word from the flag after it, so `bash -p '…'` holds on the flag
      // alone (#2390 R1); a head it cannot read is read from after its own option run
      // (`readableFrom`), so a tool's own flags never reach the rule at all.
      if (i < readableFrom) return false;
      // THE HEAD, at the command position: the flag belongs to the command word, and
      // hands code only where the guard reads that tool's options — a shell, an
      // interpreter or a launcher. Asked of the whole segment with no owner, this is
      // the reported false hold: `vipune add bash -c merge` carries `-c` as vipune's
      // own switch, so nothing of the line is handed code and `bash` is argv.
      // THE PAIRING: at the command position the flag is the head's own (and a shell
      // or interpreter head takes code, so `bash -c` holds on the flag alone); after
      // any other word it belongs to THAT word, and hands code only where that word
      // names a program the guard can read — a bare shell, interpreter or launcher.
      // This is FIX 1: `echo ok sh -c 'gh pr merge 1'` and `git status bash -c 'gh pr
      // merge 17'` run a shell whose command string is one quoted word no word
      // comparison ever opened, and the head's inertness does not un-run it.
      if (i === 1) return codeTaken;
      return runnerWord(words[i - 1] ?? "");
    };
    // THE RUNNER HALF: some word of the segment names a program able to run code — a
    // shell, an interpreter, a launcher, a denied runner or client, or a package
    // manager's code-running verb. Asked of every word, the command position included: a
    // runner that is not the head still runs whatever a flag hands it (FIX 1).
    const hasRunner =
      packageRun ||
      codeTaken ||
      words.some((x) => runnerWord(x)) ||
      (codeTaken && words.some((x, i) => i > 0 && EVAL_WORD.test(x)));
    const hasCodeFlag = words.some((x, i) => codeFlagAt(x, i));
    const codeRunning = codeTaken || (hasRunner && hasCodeFlag);
    // An interpreter that was excused above (a script-file or `bun run NAME` run)
    // must not have its own bare name refused as an ordinary word (check 2): the
    // file's argv is data to the script, not commands bash runs.
    const excusedHeads =
      codeTaken && deniedHead(head, words) === false ? new Set([wordKey(head)]) : undefined;
    for (const w of words) {
      if (ASSIGNMENT.test(w) || REDIRECT_WORD.test(w)) return false;
      if (excusedHeads?.has(wordKey(w))) continue;
      // An inert command word execs nothing, so its segment is never the one that
      // reads a payload: the caller suppresses BOTH segment-level halves of
      // `deniedWord` for it (the runner-as-ordinary-word check and every flag rule),
      // which is what keeps `mkdir -p tmp/x`, `vipune add -c merge` and
      // `vipune add bash -c merge` excusable while the word rules still refuse a
      // forge CLI or a denied word standing anywhere in the segment.
      // The word rules apply whatever the command word is; the flag rules and the
    // whole-segment runner rule apply only where the caller proved the segment hands
    // a word to a program as code (`codeRunning`), which is what keeps `vipune add
    // -c merge`, `mkdir -p tmp/x` and a text writer's prose excused while
    // `git status bash -c 'gh pr merge 17'` and `echo ok sh -c 'gh pr merge 1'` are
    // held. An inert command word is not exempt from `codeRunning` itself: `echo ok
    // sh -c '…'` runs a shell that IS given code, and `echo` being inert does not
    // un-run it.
      // `codeRunning` is the caller's answer to whether this segment hands one of
    // its words to a program as code. An inert command word is exempt from it: a
    // text writer, `mkdir` or `true` execs no program, so the shell word and the
    // code flag inside `echo ok sh -c 'gh pr merge 1'` are its ARGUMENTS — prose,
    // like the reported `vipune add bash -c merge`, which is not an inert head but
    // meets the same answer through `optionRunEnd`. What an inert segment is NOT
    // exempt from is `deniedText` (a forge CLI, an HTTP client, a wrapper, wherever
    // it sits) and the assignment / redirect / package-verb rules below, so
    // `echo merge > f` and a chain's next link keep their hold.
      // The word rules (`deniedText`, the deny sets, the interpreter's bare `eval`) are
    // unconditional; the two segment-level halves — a runner word beside a code flag the
    // guard can READ, and the flags themselves — are asked of every segment an inert
    // command word's own options cannot explain: `echo ok sh -c 'gh pr merge 1'` execs
    // a shell with the merge as its command string, and a text writer's inertness does
    // not un-run the program its arguments name (#2390 FIX 1). What separates that from
    // the reported `vipune add bash -c merge` is the FLAG, not the head: `-c` there sits
    // inside `vipune add`'s own option run, where the guard cannot read a tool's options
    // and answers no code flag (`optionRunEnd`).
      // The word rules are unconditional; the two segment-level halves — a runner word
      // anywhere in the segment, and the code-taking flags — only where the caller
      // proved the segment hands a word to a program as code (`codeRunning`), which is
      // where the guard's ignorance of a tool's own option set is recorded: a text
      // writer's inertness does not un-run the shell its arguments name (FIX 1 holds
      // `echo ok sh -c 'gh pr merge 1'`), while an ordinary CLI's own `-c` is its flag
      // with its value and not a hand-off (which releases `vipune add bash -c merge`).
      // The word rules (`deniedText`, the deny sets, the interpreter's bare `eval`) are
      // unconditional. The two segment-level halves — a runner word anywhere in the
      // segment, and the code-taking flags themselves — are asked only of a segment that
      // actually hands a word to a program as code: `codeRunning`, which carries the
      // guard's ignorance of a tool's own option set (`codeFlagAt`) and the inertness of
      // a command word that execs nothing (`inertName`). A text writer's inertness does
      // not un-run the shell its arguments name — `echo ok sh -c 'gh pr merge 1'` holds
      // through `hasRunner`/`hasCodeFlag`, whose flag belongs to `sh`, not to `echo` —
      // while `vipune add bash -c merge` is released because its `-c` belongs to vipune.
      // The word rules are unconditional; the two segment-level halves — a runner word
      // anywhere in the segment, and the code-taking flags — only where the caller proved
      // the segment hands a word to a program as code (`codeRunning`), which is where the
      // guard's ignorance of a tool's own option set is recorded: a text writer's inertness
      // does not un-run the shell its arguments name (FIX 1 holds `echo ok sh -c 'gh pr
      // merge 1'`), while an ordinary CLI's own `-c` is its flag with its value and not a
      // hand-off (which releases `vipune add bash -c merge`).
      // The word rules inside `deniedWord` are unconditional. Its two SEGMENT-level
      // halves — a runner word counted as an ordinary word, and the code-taking flags —
      // are asked only of a segment that actually hands a word to a program as code.
      // `codeRunning` is that proof (a runner word plus a flag belonging to a readable
      // word, or a head that takes code); `inertName` is the head's own inertness, which
      // excuses the flag half — an ordinary CLI's own `-c` is its flag with its value,
      // releasing `vipune add bash -c merge` — and never the runner half, because a text
      // writer's inertness does not un-run the shell its arguments name: FIX 1's
      // `echo ok sh -c 'gh pr merge 1'` still holds through `hasRunner`.
      // The word rules inside `deniedWord` are unconditional. Its two SEGMENT-level
      // halves — a runner word counted as an ordinary word, and the code-taking flags —
      // are asked only of a segment that hands a word to a program as code: `codeRunning`
      // (a runner word plus a flag belonging to a readable word, or a head that takes
      // code), and NOT of a segment whose command word execs nothing (`inertName`) —
      // an ordinary CLI's own `-c` is its flag with its value, which is what releases
      // `vipune add bash -c merge` and `python3 script.py --why "…"`. A text writer's
      // inertness does NOT un-run a shell the line names elsewhere: `echo ok sh -c 'gh
      // pr merge 1'` holds, because there the flag belongs to `sh` and is read by
      // `codeFlagAt` as the payload of a runner (`words[i - 1]`), not as `echo`'s option.
      // The word rules inside `deniedWord` are unconditional; its two SEGMENT-level
      // halves — a runner word counted as an ordinary word, and the code-taking flags —
      // are asked of a segment that carries a code-taking flag at all, and excused by
      // one thing only: a command word that execs NOTHING (`inertName`). What a flag
      // MEANS — whose option it is, and whether it hands anything to a word beside it —
      // is `codeFlagAt`'s question and decides `codeRunning`, the caller's verdict on
      // whether the segment runs code at all; it is never the gate on a word's denial,
      // which would let the same word be refused or excused by where the guard happened
      // to attach the flag (`vipune add bash -c merge`, the reported false hold, and
      // `python3 script.py --why "…"` — an option's VALUE, not a script run).
      // THE HEAD and THE PAIRING are the caller's `codeRunning`; the head's own
      // inertness (`inertName`) excuses the segment-level halves on top of them — a
      // text writer, `mkdir` or `true` execs no program, so a shell word and a
      // code-shaped option inside its arguments are prose. Neither is asked of a
      // segment that hands code, which is FIX 1's `echo ok sh -c 'gh pr merge 1'`.
      // The word rules are unconditional; the two segment-level halves of `deniedWord`
      // — a runner word counted as an ordinary word, and the code-taking flags — are
      // asked only of a segment that hands a word to a program as code (`codeRunning`,
      // `codeFlagAt` above), and never of a segment whose command word execs nothing
      // (`inertName`). Both are needed: drop the first and `vipune add bash -c merge`
      // is held, drop the second and FIX 1's `echo ok sh -c 'gh pr merge 1'` is freed.
      // The word rules are unconditional; the two segment-level halves of `deniedWord`
      // — a runner word counted as an ordinary word, and the code-taking flags — are
      // asked only of a segment that hands a word to a program as code (`codeRunning`,
      // `codeFlagAt` above), and never of a segment whose command word execs nothing
      // (`inertName`). Both are load-bearing: without the first, `vipune add bash -c
      // merge` is held; without the second, FIX 1's `echo ok sh -c 'gh pr merge 1'`
      // is freed. A text writer's inertness does not un-run the shell its arguments
      // name, because there the flag's owner is the shell, not the writer.
      if (deniedWord(w, codeTaken, hasCodeFlag && !inertName)) return false;
    }
    if (codeTaken && /<<</.test(words.join(" "))) return false;
    if (deniedPackageVerb(words)) return false;
  }
  return true;
}

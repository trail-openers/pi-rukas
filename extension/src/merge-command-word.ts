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
import {
  ARITHMETIC,
  ASSIGNMENT,
  CODE_FLAG_LONG,
  CODE_FLAG_SHORT,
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
function deniedWord(w: string, codeTakenSegment: boolean, codeFlagAnywhere: boolean): boolean {
  if (w === "-") return true; // `python3 - <<EOF`, `node -`: code from stdin.
  if (deniedText(w)) return true; // forge CLI, runner, HTTP client, wrapper — in any spelling
  // #2390 fix wave — the whole-segment half of the rule. A segment that carries a
  // code-taking flag ANYWHERE reads one of its words as a program, so a shell or
  // interpreter word in ANY position (not just the head, which `COMMAND_WORD_ONLY`
  // denies only there) denies the command. Without this, `git status bash -c
  // 'gh pr merge 17'` was excused: `bash` sat in an argument and the payload was
  // one quoted word no word comparison ever opened.
  if (codeFlagAnywhere && CODE_TAKEN_HEADS.has(wordKey(w))) return true;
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
  // run is code wherever a segment carries a code-taking flag, and in a segment
  // whose command word is a shell or interpreter: `vipune add 'eval merge'` is
  // prose, `node eval merge` and `ls f deno eval 'gh pr merge 1'` are not.
  if ((codeTakenSegment || codeFlagAnywhere) && EVAL_WORD.test(w)) return true;
  // The code-taking flags themselves. Read as words when the segment carries one
  // anywhere (the check that fires for `<inert head> bash -c '…'`), and always
  // for a segment whose command word is a shell or an interpreter. Long forms are
  // read as LITERAL flag names, never as a word embedded in an option: a tool's own
  // `--eval` / `--print` option (`vipune --eval`, `rg --p`, `vipune -c`) is prose
  // when that tool is neither the command word nor accompanied by a code flag in
  // its own segment.
  //
  // A shell or interpreter's OWN single-letter option (`bash -e`, `python3 -q`) is
  // not code, so a cluster of letters only counts when it holds a letter that
  // actually takes code in that family — `c` (the command string), `e` (execute a
  // string / run a command) or `p` (print an expression) — and a long form counts
  // only when it IS one of the literal code-flag names. A tool's own option of that
  // spelling (`vipune --eval`, `rg -c`) reaches here only when some word of its
  // segment names a shell or interpreter, which is what `codeFlagAnywhere` pairs
  // with in the two checks above.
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
    // An option that shares a name with a code flag's LETTER is not a code flag
    // when it belongs to an ordinary tool that takes no value there: `mkdir -p` and
    // `rm -r` create and delete, they do not print or run the word after them, and
    // their flag's "value" is not a word of the segment at all. Without that
    // exclusion `mkdir -p tmp/x bash` held on the `-p`, the exact over-refusal
    // #2390 exists to remove. A shell's own `-p` is still a code flag, because
    // there the segment's command word is the shell (`codeTaken` below) and the
    // payload is the word after the flag.
    const codeFlag = (w: string): boolean =>
      w === "-" ||
      CODE_FLAG_LONG.test(w) ||
      !(CODE_FLAG_SHORT.test(w) && INERT_CODE_LETTER_OPTIONS.has(wordKey(w)));
    const codeFlagAnywhere = words.some((w) => w !== head && codeFlag(w));
    const codeTaken = CODE_TAKEN_HEADS.has(wordKey(head));
    // An interpreter that was excused above (a script-file or `bun run NAME` run)
    // must not have its own bare name refused as an ordinary word (check 2): the
    // file's argv is data to the script, not commands bash runs.
    const excusedHeads =
      codeTaken && deniedHead(head, words) === false ? new Set([wordKey(head)]) : undefined;
    for (const w of words) {
      if (ASSIGNMENT.test(w) || REDIRECT_WORD.test(w)) return false;
      if (excusedHeads?.has(wordKey(w))) continue;
      if (deniedWord(w, codeTaken, codeFlagAnywhere)) return false;
    }
    if (codeTaken && /<<</.test(words.join(" "))) return false;
    if (deniedPackageVerb(words)) return false;
  }
  return true;
}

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
 *      position. Command words are read after `unwrap` has seen through
 *      `env`/`sudo`-style wrappers; ARGUMENTS are read as words too. That is the
 *      difference between this and a per-segment head test, and it is deliberate:
 *      it is what keeps a command whose argument spells `gh`, `curl`, `bash`,
 *      `npm install` or `xargs` — or the same word spelled with a separator inside
 *      it (`bash-merge.sh`, `merge-node.py`, `x-args-runner`), where the trigger's
 *      word-boundary patterns never fire — held. A path's dotted extension is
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
import { MERGE_COMMAND_SIZE_BOUND } from "./merge-size.ts";

/**
 * The switch (#2390 R7). `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD=0` restores the
 * pre-#2390 classifier byte for byte: every command the trigger fired on goes to
 * the grammar and the fallback exactly as before, including the `not-a-forge-
 * command` holds for a memory write, a branch name or a file path that spells the
 * word. It exists because this widens a guard that protects merges: an operator
 * who wants the old over-refusal back — the version that never excuses a command
 * on its words — gets it with one variable, not a code change. Only the literal
 * `"0"` turns it off; unset and any other value leave it on.
 *
 * Read at CALL time, not at module load — the same reason
 * `forge-read-off-switch.ts` gives: the merge smoke files pin both arms in one
 * bun process, and a load-time read would let one file's pin silently decide the
 * arm for the next.
 */
export function commandWordExemptionEnabled(): boolean {
  return process.env.PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD !== "0";
}

/**
 * Words that reach a forge, run code, or fetch and run code — compared against
 * EVERY word of the line, command word or argument (see check 2 in the module
 * doc). Lowercase and extension-stripped by `wordKey`.
 *
 * Deliberately NOT the trigger's `FORGE_WORD`: `git` is absent (#2390 R4 — git
 * cannot land a forge PR, and the classifier had no git handling to keep), an
 * ordinary CLI (`vipune`, `rg`, `ls`, `jq`) is absent, and the bare interpreter
 * NAMES are absent too — those are denied in command position by `deniedHead`,
 * which is what lets `python3 scripts/order.py … --why "…"` stay in the not-held
 * list. What stays here wherever it sits is the whole class of things that can
 * execute the words around it — `eval`, `source`, `.`, `xargs`, `parallel`, the
 * runners and the HTTP clients — which is why `make merge`, `just merge` and a
 * `vipune add "… xargs …"` land on opposite sides of the line.
 */
const DENIED_WORDS = new Set([
  // Forge CLIs, including the hub fork's own name.
  "gh",
  "glab",
  "hub",
  // HTTP clients: a REST merge is one URL away.
  "curl",
  "wget",
  "http",
  "https",
  "httpie",
  // Shells are refused as a COMMAND WORD (`deniedHead`), not in the whole-line
  // scan: a shell's own SCRIPT-FILE run is refused (#2390 R1 — "reading code from
  // stdin, a here-doc or `-`… holds the segment", and a shell script is opaque to
  // both this guard and the trigger), so `bash scripts/merge-report.sh` keeps its
  // hold, while the same word inside an inert command's PROSE
  // (`vipune add "bash ran the merge"`) is exactly the false hold this issue
  // removes. Every other interpreter running a SCRIPT FILE stays exempt — the case
  // the issue reports — because its argv is data to the script, not commands bash
  // runs; an interpreter given CODE is held by its code-taking flag below,
  // whatever the body spells.
  "eval",
  "source",
  // `. merge.sh` sources its argument; `simpleCommands` gives the bare `.` its
  // own word, so the command word test catches it (a `.`-prefixed NAME such as
  // `./x` is caught by `PATH_HEAD` instead).
  ".",
  "xargs",
  "parallel",
  // Runners that fetch and run a package this guard cannot read. The package
  // MANAGERS (`npm`, `pip`, `yarn`, …) are not here: they are refused as a command
  // word, and their verbs are read by `deniedPackageVerb`, so a manager named in
  // an argument of an inert command (`vipune add "npm install merge-pkg"`) is prose
  // while `npm install merge-pkg` itself stays held.
  "npx",
  "bunx",
  "uvx",
  "pnpx",
  "dlx",
  // Shell reserved words: `for`/`while`/`if`/`case` and the rest are parsed by bash
  // itself and are not commands at all, so an allowlist that named only executables
  // would have to treat one as an inert head. It must not: `for x in merge; do vipune
  // add x; done` runs a body this predicate has not read, and the loop head is the
  // word that builds the command bash execs. Naming them denied keeps every one of
  // them held, which is the fail-safe direction for a positive allowlist.
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "case",
  "esac",
  "for",
  "foreach",
  "select",
  "until",
  "while",
  "do",
  "done",
  "in",
  "coproc",
  "function",
]);

/**
 * Dotted suffixes that mark a name as DATA rather than a program. A word whose
 * final suffix is one of these may lose it to `wordKey` and still be excused
 * (`scripts/order.py` keys to `scripts/order`, which no rule names); any other
 * suffix (`ghcli`, `merge.sh` spelled as one word to a non-shell) is refused, so
 * suffix-stripping cannot launder a denied word into a name.
 */
const CODE_SUFFIXES = new Set([
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "mjs",
  "cjs",
  "json",
  "md",
  "txt",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "cc",
  "cpp",
  "h",
  "hpp",
  "css",
  "html",
  "yml",
  "yaml",
  "toml",
  "csv",
  "lock",
]);

/**
 * The command words that run code and are therefore refused in COMMAND position
 * only, never in the whole-line scan: a name inside an inert command's PROSE
 * (`vipune add "bash ran the merge"`) is the false hold this issue exists to
 * remove, while the same word as the command word is the hazard. `sh` and friends
 * keep their script-file hold in `deniedHead`; the interpreters keep theirs.
 */
const COMMAND_WORD_ONLY = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "csh",
  "tcsh",
]);

/**
 * The three forge CLIs, named apart so a word that IS one of them is refused on
 * its exact text, ahead of any `wordKey` extension-stripping that could turn `gh`
 * out of a name like `gh.py`. `hub` is here because it can land a merge
 * (`hub merge <url>`), unlike an ordinary CLI such as `vipune`.
 */
const FORGE_CLIS = new Set(["gh", "glab", "hub"]);

/**
 * An interpreter or shell asked to EVALUATE a string rather than run a file
 * (`node eval …`, `deno eval …`, `irb -e …`). A leading dash never reaches here:
 * `-e` and `--eval` are read as code-taking flags in `deniedWord`, so this is the
 * bare-verb form the argv of those CLIs takes. The separator before the word is a
 * true word separator, not merely a non-word character: a word that merely
 * CONTAINS `eval` (`--evaluate`, `evaluator`, `retrieval`) is a NAME, and holding
 * those is the over-refusal #2390 exists to remove.
 */
const EVAL_WORD =
  /(?:^|[^\S\n]|[-_=/:.,([{}<])eval(?![a-z0-9_])/i;

/**
 * A word that merely BEGINS with a forge CLI name (`hubcli mr merge 4`): the
 * trigger's `FORGE_WORD` matches `hub` inside such a name, because its word
 * boundary looks at the character BEFORE the word, not after it. The command-word
 * rule holds whatever the trigger could have read — it never excuses a command the
 * guard holds today — so these names are refused on their prefix, and only the
 * exact CLI word (`hub`, `gh`, `glab`) is compared elsewhere.
 */
const FORGE_PREFIX = /^(?:gh|glab|hub)[a-z0-9_.-]+$/i;

/**
 * The last dotted suffix of a word, lowercase, or `""` when it carries none — the
 * shape `wordKey` strips, so a suffix that is not a code extension cannot turn a
 * denied word into a name.
 */
const LAST_SUFFIX = /\.([a-z0-9]+)$/i;

/**
 * `gh` subcommand pairs (`pr comment`, `workflow run`, `release create`, …) that
 * are not the one landing command, so a merge word in their arguments is prose
 * whatever else they carry — a `--body`, a `--body-file`, a label name or a
 * workflow file (#2390 R12b: "a gh pr subcommand other than the landing one is
 * never a landing command, whatever its arguments or body file contain").
 *
 * Matched on the two words after the CLI, because the classifier's own read
 * allowlist reaches only `view|list|checks|diff|status|create`; the verbs the
 * trigger held for a merge word (`comment`, `edit`, `review`, `ready`, the
 * workflow and run verbs, `release create`, `alias`) are exactly what this
 * releases. A `gh` command word that is not literally `gh` is refused by
 * `deniedWord`, so no name trick reaches this list.
 */
const GH_NON_LANDING_PAIRS = new Set([
  "pr comment",
  "pr edit",
  "pr review",
  "pr ready",
  "pr close",
  "pr reopen",
  "pr lock",
  "pr unlock",  "issue comment",
  "issue edit",
  "issue close",
  "issue reopen",
  "issue lock",
  "issue unlock",
  "release create",
  "release edit",
  "release upload",
  "release delete",
  "label create",
  "label edit",
  "label delete",
  "workflow run",
  "workflow enable",
  "workflow disable",
  "run list",
  "run view",
  "run rerun",
  "run cancel",
  "run watch",
  "alias set",
  "alias delete",
  "alias list",
  // Reads — each also sits on the allowlist's own read-only list; they are named
  // here so this predicate excuses them without consulting that list, and so a
  // read whose argument spells the word (`gh issue view 2390 --json title`,
  // `gh pr view 3 --json merges`) is never held for its prose.
  "pr view",
  "pr list",
  "pr checks",
  "pr diff",
  "pr status",
  "issue view",
  "issue list",
  "release list",
  "release view",
  "label list",
  "repo view",
  "extension list",
]);

/**
 * A flag whose argument is code: a SHORT cluster holding `c`, `e` or `p`
 * (`-c`, `-e`, `-lc`, `-Eux`), or one of the long forms (`--eval`, `--print`,
 * `--command`, `--exec`). This is the inline-code half of #2390 R1 — `bun -e
 * merge` is held by its flag while `bun run x.ts` carries no such flag.
 *
 * A LONG flag is matched literally, never as a cluster: `--no-hybrid`, `--merge`
 * and `--force-with-lease` are flags, not `-` + `n` + `o-hybrid`; reading them as
 * clusters held `vipune add "…" --no-hybrid`, a reported false hold.
 *
 * The rule is applied only to a segment whose command word is a shell or an
 * interpreter (`CODE_TAKEN_HEADS`), which is what makes it mean anything: `grep
 * -c`, `vipune -c` and `gh pr merge -p` are flags of tools that take no code at
 * all. That is the distinction the issue's decision draws ("a shell or
 * interpreter given inline code", and an option shape the predicate does not
 * recognise holds the segment), and it is the honest limit of reading flags from
 * text: the guard knows which words are shells and interpreters, and nothing about
 * any other tool's option set.
 */
const CODE_FLAG_SHORT = /^-[a-zA-Z]*[cep][a-zA-Z]*$/;
const CODE_FLAG_LONG = /^--(?:eval|print|command|exec)$/;
/**
 * The code-taking flag of an option-taking tool whose name ENDS in that flag:
 * `vipune --no-hybrid` carries `hybrid`, `vipune --eval` carries the word
 * `eval`. A long flag is read literally, so a tool's own `--eval`/`--print` is
 * that tool's option, not code: only a shell or interpreter segment reads flags
 * as code, and `CODE_TAKEN_HEADS` is what says which segment that is.
 */
const LONG_FLAG_WITH_CODE_WORD = /^--[a-z0-9-]*(?:eval|print|command|exec)$/i;
/** Command words whose flags can carry code, so a code flag in that segment counts. */
const CODE_TAKEN_HEADS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "csh",
  "tcsh",
  "python",
  "python2",
  "python3",
  "node",
  "nodejs",
  "bun",
  "deno",
  "ruby",
  "perl",
  "php",
  "lua",
]);

/**
 * The comparison key for one word: lowercase, with the dotted extension of each
 * `/`-separated segment stripped. Its ONE job is to let a SCRIPT FILE run stay
 * exempt while the interpreter's own bare name is denied: `scripts/order.py` keys
 * to `scripts/order`, which no deny rule names, while `python3` has no extension
 * to strip and is therefore denied. `bun run smoke-tests/test-merge-guard.ts`
 * keys its last segment to `smoke-tests/test-merge-guard` — a name, not a word on
 * the list — which is the case the trigger used to hold (#2390 R2 moves it out of
 * the must-HOLD table).
 *
 * It is deliberately narrow, because a key is how a deny rule gets dodged:
 * `evil.py` must still key to the denied `evil`, and a name may not be rebuilt
 * into something else by dropping a suffix that is not an extension. So only the
 * FINAL dotted suffix of each segment is removed, and the bare word is compared
 * separately in `deniedWord` (which is what catches `bun.py` — its key is `bun`,
 * which would excuse it, but its text is not a denied word and its key is).
 */
function wordKey(w: string): string {
  return w
    .toLowerCase()
    .split("/")
    .map((part) => part.replace(/\.[a-z0-9]+$/g, ""))
    .join("/");
}

/**
 * The interpreters that take a script by POSITION — `python3 script.py …` is the
 * not-held row this issue reports, so their own name is refused only in command
 * position. `bun`/`node`/`deno` are not here: they have no positional script form
 * (`bun FILE`, `node FILE` run the file directly, and `bun run NAME` runs a
 * package script), so their name is refused wherever it appears.
 */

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
  if (rest[1] === "run" && rest.slice(2).some((a) => !a.startsWith("-") && !CODE_RUNNING_PACKAGE_VERBS.has(wordKey(a)) && !wordKey(a).includes("."))) return false;
  return true;
}

/**
 * Package managers, refused as a command word because their verb may run fetched
 * or lifecycle code (`deniedPackageVerb`); named apart from `DENIED_WORDS` so a
 * manager inside an inert command's prose is not held.
 */
const PACKAGE_MANAGERS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "pip",
  "pip3",
  "uv",
  "cargo",
  "gem",
]);

/** The interpreter words, matched on their bare (extension-stripped) key. */
const INTERPRETERS = new Set([
  "python",
  "python2",
  "python3",
  "node",
  "nodejs",
  "bun",
  "deno",
  "ruby",
  "perl",
  "php",
  "lua",
]);

/** Whether one word of a command line names something this predicate cannot excuse. */
function deniedWord(w: string, codeTakenSegment: boolean): boolean {
  if (w === "-") return true; // `python3 - <<EOF`, `node -`: code from stdin.
  if (deniedText(w)) return true; // forge CLI, runner, HTTP client, wrapper — in any spelling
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
  // flag forms are caught above by `CODE_FLAG_*`).
  // The EVAL_WORD rule is the interpreter's bare verb (`node eval …`), which is
  // an argument only for a segment whose head is an interpreter: `vipune add
  // 'eval merge'` is prose, `node eval merge` is code.
  if (codeTakenSegment && EVAL_WORD.test(w)) return true;
  // The code-taking flags of a segment whose command word is a shell or an
  // interpreter. Long forms are read as LITERAL flag names, never as a word
  // embedded in an option: a tool's own `--eval` / `--print` option (`vipune
  // --eval`, `rg --p`, `vipune -c`) is prose when that tool is not the
  // interpreter, and `CODE_TAKEN_HEADS` is the only thing that says it is.
  if (!codeTakenSegment) return false;
  // A shell or interpreter reads code from a flag. Its OWN single-letter option
  // (`bash -e`, `python3 -q`) is not code, so a cluster of letters only counts
  // when it holds a letter that actually takes code in that family — `c` (the
  // command string), `e` (execute a string / run a command) or `p` (print an
  // expression) — and a long form counts only when it IS one of the literal
  // code-flag names. A tool's own option of that spelling (`vipune --eval`,
  // `rg -c`) never reaches here, because the segment's command word is not a
  // shell or interpreter.
  if (CODE_FLAG_LONG.test(w)) return true;
  return CODE_FLAG_SHORT.test(w);
}

/**
 * Whether the raw text holds an arithmetic expansion `$((`.
 *
 * `simpleCommands` treats `$(` as the start of a command substitution and knows
 * nothing about the arithmetic form, so `vipune add $((1+1)) merge` reaches this
 * module as the words `vipune add`, `1+1`, `merge` — three segments where bash
 * runs ONE command. A segment the lexer invented would be judged on its own, and
 * a merge-bearing first segment would be excused on words the command never
 * carried. An arithmetic expansion computes a number and runs nothing, so the
 * command is NOT refused for it; it is simply not excusable on words, and the
 * rule refuses to read text whose segmentation it cannot trust. (#2390 keeps
 * `vipune add $((1+1)) merge` on today's path, where the merge-word trigger and
 * the fallback hold it — the same answer as base.)
 */
const ARITHMETIC = /\$\(\(/;

/**
 * Whether the command begins with a leading `timeout [options] DURATION` and the
 * command that follows is a bare `gh pr merge` / `glab mr merge` — the shape
 * #2390 R11 reports, where the guard held a sanctioned merge only because
 * `timeout` stood where it required `gh` to stand. `timeout` alone is admitted
 * (not `env`, `nice` or `sudo`, whose verdicts this issue leaves where they are):
 * its duration and its two valued options are the only words it contributes, so
 * the wrapped command can be classified exactly as if it stood alone.
 */
const TIMEOUT_PREFIX =
  /^\s*(?:g)?timeout(?:[ \t]+(?:-s[ \t]+\S+|-k[ \t]+\S+|-\S+))*[ \t]+\d+(?:\.\d+)?[smhd]?[ \t]+/;
/**
 * A bare `gh pr merge` / `glab mr merge` (with its optional repo selector) — the
 * only command shape this wrapper is transparent for. Anything else keeps today's
 * verdict.
 */
const FORGE_MERGE_HEAD = /^(?:gh|glab)[ \t]+(?:-R[ \t]+\S+[ \t]+)?(?:pr|mr)[ \t]+merge(?:$|[ \t]\S*)/;

/**
 * The command line a leading `timeout [options] DURATION` wraps, or undefined
 * when there is none. The two valued options are listed rather than skipped
 * blindly: a `-s`/`-k` whose VALUE looks like the command is not a command, and
 * guessing wrong there would classify a signal name as a merge.
 */
export function unwrapMergeTimeout(command: string): string | undefined {
  if (/[$`|&;()\\]/.test(command)) return undefined; // a wrapped command bash builds, not one it runs literally
  const m = TIMEOUT_PREFIX.exec(command);
  if (m === null) return undefined;
  const rest = command.slice(m[0].length).trim();
  // Only a bare forge merge command is unwrapped. Anything else — a shell, a
  // substitution, a chain, the current-branch form with no number — keeps today's
  // verdict, so this cannot move a shape the issue did not name.
  return FORGE_MERGE_HEAD.test(rest) ? rest : undefined;
}

/**
 * A command word given with quotes, an escape or an expansion in the RAW text:
 * `"vipune" add merge`, `\vipune add merge`, `$GH add merge`. `simpleCommands`
 * performs bash's quote removal, so the module's own tests on the words it returns
 * cannot see that the word was quoted — and R5 says a command word that is quoted,
 * escaped or expanded is not literally readable and holds the command, exactly as
 * `hasComplexCommandWord` does for the trigger. This reads the RAW text the way that
 * rule does (a per-segment head, before `unwrap`, so a `VAR=` prefix is skipped the
 * same way) and is the rule that keeps `"vipune" add merge` held.
 */
const COMPLEX_HEAD = /^[^\s]*[$`'"\\]/;
function hasQuotedCommandWord(command: string): boolean {
  for (const seg of command.split(/[;|&\n()]/)) {
    const words = seg.trim().split(/\s+/).filter((w) => w !== "");
    const head = words.find((w) => !/^[A-Za-z_]\w*=/.test(w));
    if (head !== undefined && COMPLEX_HEAD.test(head)) return true;
  }
  return false;
}

/**
 * A `git` helper or alias body: `!` is how git hands the rest of the word to a
 * shell (`git config alias.m '!sh -c …'`, `git -c alias.x=!gh pr merge x`). The
 * `!` survives `simpleCommands` and `unwrap` as part of the word, so the rule
 * reads the raw text: any `!` outside single quotes means a command line git
 * would run, and neither this predicate nor the trigger can read it (#2390 R4 —
 * git is exempt for every subcommand EXCEPT one that carries a helper body).
 * An apostrophe-quoted helper (`'!sh -c gh'`) is single-quoted, so its `!` is
 * invisible to this pass, as the raw-text rule of check 3 intends.
 */
const GIT_HELPER = /(?:^|[^a-zA-Z0-9_])!/;

/** A `VAR=value` prefix — one `unwrap` drops without judging (check 3). */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** A redirection or fd duplication, including `<<<` and `<(` (check 3). */
const REDIRECT_WORD = /^(?:\d*[<>]|&>)/;
/**
 * A command word named by PATH: absolute, `.`/`..`-relative, or home-relative.
 * A `.`-prefixed NAME (`..merge-notes.md`, `a.b.sh`) is not a path, so the
 * `.`-relative forms require a separator after the dots.
 */
const PATH_HEAD = /^(?:\/|\.\.?\/|~)/;

/**
 * The raw-text half of check 3: what `simpleCommands` cannot be relied on to
 * reveal. It performs bash's quote removal and opens each `$(…)`/backtick body as
 * its own command, so it reports substitutions (check 1 reads them) but strips
 * quotes and escapes rather than reporting them. This pass reads the raw text the
 * way bash tokenises it and refuses what a readable word cannot be built from:
 *
 *   - a backslash outside single quotes — `bash\ -c\ gh` re-assembles into one
 *     word, and `\$` hides an expansion from the tests below;
 *   - a `$` or a backtick outside single quotes — both expand. Inside single
 *     quotes they are literal to bash, so `vipune add 'gh pr merge 1'` is exactly
 *     as inert as the same words unquoted;
 *   - any `$`/backtick inside double quotes — a double-quoted body still expands;
 *   - a brace group (`{ …; }`) or a comment (`# …`) outside quotes — bash reads
 *     them as structure, not words, so `ls f # merge notes` is held and
 *     `ls f 'merge notes'` is not;
 *   - a quote that no closing quote closes ON THAT LINE — the text is not a
 *     command bash would run. Quote state is per line, because bash closes a quote
 *     at a newline: an apostrophe in a here-doc body (`cat > f <<'EOF'` with
 *     `don't`) opens no quote on the lines that follow, and a whole-string scan
 *     would call every such command unreadable. A BALANCED quote on a line
 *     (`vipune add "the merge guard"`) is bash's ordinary quoting and is not a
 *     hold — that is the reported false hold this issue exists to remove.
 *
 * A quoted word is refused only for what a quote can hide, never for being
 * quoted: holding `vipune add "… gh pr merge 12 …"` for its quotes would be the
 * exact false hold this issue exists to remove. The trigger's
 * `expansion-command-word` rule, which fires first, keeps refusing a quote in
 * COMMAND position (`"vipune" add merge`), so the two rules agree.
 */
function unreadableShape(command: string): boolean {
  // Per line: bash ends a quote at a newline, so a `'` in a here-doc body is
  // literal text and opens nothing (see the doc above).
  for (const line of command.split("\n")) {
    let quote: "'" | '"' | undefined;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i] as string;
      if (quote === "'") {
        if (ch === "'") quote = undefined;
        continue;
      }
      if (quote === '"') {
        if (ch === '"') quote = undefined;
        continue;
      }
      if (ch === "\\") return true;
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === "$" || ch === "`" || ch === "#" || ch === "{" || ch === "}") return true;
    }
    if (quote !== undefined) return true; // a quote nothing closed on this line
  }
  return false;
}

/**
 * Whether the words hold a package manager whose verb runs fetched or lifecycle
 * code. The bare manager name is already denied (`DENIED_WORDS`); this reads the
 * verb that follows it, so `npm ls` and `pip list` stay reads while `npm install`,
 * `pip install`, `yarn add` and `npm run` are not excused — each runs bytes this
 * guard cannot read. The issue leaves the runners and package managers to the
 * implementer; holding them is the safe side of that decision, and the not-held
 * list stays exactly the issue's.
 */
const CODE_RUNNING_PACKAGE_VERBS = new Set([
  "install",
  "add",
  "remove",
  "update",
  "upgrade",
  "run",
  "test",
  "exec",
  "patch",
  "dlx",
]);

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

/**
 * Whether one word denies the command however it is spelled. The bare word and
 * its extension-stripped key, plus two shapes the stripping must not launder:
 * a word whose final suffix is not a code extension (`ghcli`, `curl.exe`) and a
 * denied word glued to a flag letter (`-xargs`, the `--exec` of a false hold).
 */
function deniedText(w: string): boolean {
  const lower = w.toLowerCase();
  if (FORGE_CLIS.has(lower)) return true;
  if (FORGE_PREFIX.test(lower)) return true; // `hubcli`, `ghcli`, `glabx`
  const key = wordKey(w);
  if (DENIED_WORDS.has(lower) || DENIED_WORDS.has(key)) return true;
  if (FORGE_CLIS.has(key)) return true;
  // A final suffix that is not a known data extension may not be stripped away to
  // excuse a denied word (`ghcli`, `curl.exe`), and a denied word glued to a flag
  // letter is still that word (`-xargs`).
  const suffix = LAST_SUFFIX.exec(lower)?.[1];
  if (suffix !== undefined && !CODE_SUFFIXES.has(suffix) && DENIED_WORDS.has(key)) return true;
  const glued = /^-[a-zA-Z]+$/.test(lower) ? lower.slice(1) : undefined;
  return glued !== undefined && DENIED_WORDS.has(glued);
}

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
    if (head.toLowerCase() === "gh" && ghPairIsNonLanding(argv)) continue;
    // An interpreter in command position is refused here, and every other denied
    // word is refused wherever it sits (below).
    if (deniedHead(head, words)) return false;
    // A shell or interpreter segment reads its code from a flag, from stdin or
    // from a here-doc; every other segment's flags belong to a tool this
    // predicate knows nothing about, so they are read as words only.
    const codeTaken = CODE_TAKEN_HEADS.has(wordKey(head));
    // An interpreter that was excused above (a script-file or `bun run NAME` run)
    // must not have its own bare name refused as an ordinary word (check 2): the
    // file's argv is data to the script, not commands bash runs.
    const excusedHeads = codeTaken && deniedHead(head, words) === false ? new Set([wordKey(head)]) : undefined;
    for (const w of words) {
      if (ASSIGNMENT.test(w) || REDIRECT_WORD.test(w)) return false;
      if (excusedHeads !== undefined && excusedHeads.has(wordKey(w))) continue;
      if (deniedWord(w, codeTaken)) return false;
    }
    if (codeTaken && /<<</.test(words.join(" "))) return false;
    if (deniedPackageVerb(words)) return false;
  }
  return true;
}

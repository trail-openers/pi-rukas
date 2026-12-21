/**
 * #2390 — the word lists the command-word predicate reads.
 *
 * Cut from `merge-command-word.ts` along the seam the repo already uses for the
 * classifier (`merge-lex-views.ts` holds the trigger's patterns, this holds the
 * predicate's vocabulary): every decision lives with the predicate that makes it,
 * and every name a decision consults lives here, so adding a tool to the allowlist
 * is a one-line edit in one file and cannot move a rule by accident.
 *
 * Nothing here judges anything. Each set is the answer to one question the
 * predicate asks, and the comment on each states WHY a word is in it — the
 * predicate's own module doc states the rules they serve.
 */

/**
 * Words that deny a command wherever they appear in it. The command words a
 * predicate merely declines to excuse (`make`, `just`, `npx`) are absent — those
 * are denied in command position by `deniedHead`, which is what lets
 * `python3 scripts/order.py … --why "…"` stay in the not-held list. What stays here
 * wherever it sits is the whole class of things that can execute the words around it
 * — `eval`, `source`, `.`, `xargs`, `parallel`, the runners and the HTTP clients —
 * which is why `make merge`, `just merge` and a `vipune add "… xargs …"` land on
 * opposite sides of the line.
 */
export const DENIED_WORDS = new Set([
  // Forge CLIs, including the hub fork's own name and the tehas code-host
  // backend (`tehas-forge change merge` lands a merge like `gh pr merge`).
  "gh",
  "glab",
  "hub",
  "tehas-forge",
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
export const CODE_SUFFIXES = new Set([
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
  "h",
  "sh",
  "bash",
  "zsh",
  "pl",
  "php",
  "lua",
]);

/**
 * The command words that run code and are therefore refused in COMMAND position
 * only, never in the whole-line scan: a name inside an inert command's PROSE
 * (`vipune add "bash ran the merge"`) is the false hold this issue exists to
 * remove, while the same word as the command word is the hazard. `sh` and friends
 * keep their script-file hold in `deniedHead`; the interpreters keep theirs.
 */
export const COMMAND_WORD_ONLY = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "csh",
  "tcsh",
]);

/** The forge CLIs, named apart so a word that IS one of them is refused on
 * its exact text, ahead of any `wordKey` extension-stripping that could turn `gh`
 * out of a name like `gh.py`. `hub` is here because it can land a merge
 * (`hub merge <url>`), unlike an ordinary CLI such as `vipune`; `tehas-forge` is
 * here because its `change merge` lands a merge exactly as `gh pr merge` does. */
export const FORGE_CLIS = new Set(["gh", "glab", "hub", "tehas-forge"]);

/**
 * Package managers, refused as a command word because their verb may run fetched
 * or lifecycle code (`deniedPackageVerb`); named apart from `DENIED_WORDS` so a
 * manager inside an inert command's prose is not held.
 */
export const PACKAGE_MANAGERS = new Set([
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
export const INTERPRETERS = new Set([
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
 * Command words whose flags can carry code, so a code flag in that segment counts.
 * This is the one place that says which segment's option set the predicate dares to
 * read: a tool outside this list has options the guard knows nothing about, so its
 * `--eval` is prose and its `-c` is its own flag.
 *
 * `php` is here because `-r` is the form that runs code: the guard reads a flag
 * LETTER, not an option table, and a family it left out would release
 * `php -r "system('gh pr merge 1')"`.
 *
 * It is a SUBSET of `INTERPRETERS` plus the shells; `CODE_RUNNING_HEADS` below is
 * the wider list the whole-segment rules use.
 */
const SHELL_NAMES = ["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh"];

export const CODE_TAKEN_HEADS = new Set([...SHELL_NAMES, ...INTERPRETERS]);

/**
 * The interpreters, shells and package-runner words that LAUNCH another command
 * with its arguments, and are therefore refused as a COMMAND WORD exactly like
 * `xargs` (#2390 fix wave). `xargs` itself is in `DENIED_WORDS` — it is refused
 * wherever it sits — and these are refused in command position so an ordinary
 * argument may still spell them (`vipune add "ssh ran the merge"` is prose, `ssh
 * host 'gh pr merge 1'` runs a command the guard has not read).
 *
 * Why each is here: a remote shell (`ssh`, `scp`), a container or namespace
 * runner (`docker`, `podman`, `kubectl`, `oc`, `nsenter`, `unshare`, `bwrap`,
 * `firejail`, `chroot`), a user switcher (`su`, `sg`, `setpriv`, `runuser`,
 * `pkexec`, `sudoedit`), a lock or pty that execs its argument (`flock`, `script`,
 * `at`, `batch`), a terminal or session that runs a command line (`tmux`, `screen`,
 * `gnome-terminal`, `xterm`, and their `-e` form), and the parallel launcher's
 * local twin. `nohup`, `env`, `sudo`, `nice`, `time`, `watch` and `xargs` are not
 * listed: `unwrap` already sees through them, so their payload's own command word
 * is judged.
 *
 * `scp` cannot run a remote command, but it is held anyway: the word is one
 * option (`-O`, a config `RemoteCommand`) away from running something, and a
 * fail-closed answer costs nothing an honest agent needs.
 */
export const LAUNCHING_HEADS = new Set([
  "ssh",
  "scp",
  "sftp",
  "docker",
  "podman",
  "kubectl",
  "oc",
  "nsenter",
  "chroot",
  "su",
  "sg",
  "setpriv",
  "unshare",
  "runuser",
  "flock",
  "script",
  "tmux",
  "screen",
  "at",
  "batch",
  "parallel",
  "gnome-terminal",
  "xterm",
  "sudoedit",
  "pkexec",
  "firejail",
  "bwrap",
  "watch",
]);

/**
 * `gh` subcommand pairs (`pr comment`, `workflow run`, `release create`, …) that
 * are not the one landing command, so a merge word in their arguments is prose
 * whatever else they carry — a `--body`, a `--body-file`, a label name or a
 * workflow file (#2390 R12b: "a gh pr subcommand other than the landing one is
 * never a landing command, whatever its arguments or body file contain").
 *
 * `pr create` / `issue create` are NOT here: a creation whose body is inline
 * (`--body "… gh pr merge 12 …"`) is refused by `ghCreationCarriesBody` in the
 * predicate, which is the #962 rule that pre-dates this list and must be asked
 * first. A creation with no inline body is excused as a read.
 *
 * Matched on the two words after the CLI, because the classifier's own read
 * allowlist reaches only `view|list|checks|diff|status|create`; the verbs the
 * trigger held for a merge word (`comment`, `edit`, `review`, `ready`, the
 * workflow and run verbs, `release create`, `alias`) are exactly what this
 * releases. A `gh` command word that is not literally `gh` is refused by
 * `deniedWord`, so no name trick reaches this list.
 */
export const GH_NON_LANDING_PAIRS = new Set([
  "pr comment",
  "pr edit",
  "pr review",
  "pr ready",
  "pr close",
  "pr reopen",
  "pr lock",
  "pr unlock",
  "issue comment",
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
  // Reads — each also sits on the classifier's own read-only list (`READ_ONLY_GH`
  // below); they are named here so this predicate excuses them without consulting
  // that list, and so a read whose argument spells the word
  // (`gh issue view 2390 --json title`, `gh pr view 3 --json merges`) cannot be
  // held for it. `pr create` / `issue create` are deliberately absent: a creation
  // whose body is inline is refused by `ghCreationCarriesBody` (#962), and that
  // rule must be asked before any pair list excuses the command.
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
 * Whether the words hold a package manager whose verb runs fetched or lifecycle
 * code. The bare manager name is already denied (`DENIED_WORDS`); this reads the
 * verb that follows it, so `npm ls` and `pip list` stay reads while `npm install`,
 * `pip install`, `yarn add` and `npm run` are not excused — each runs bytes this
 * guard cannot read. The issue leaves the runners and package managers to the
 * implementer; holding them is the safe side of that decision, and the not-held
 * list stays exactly the issue's.
 */
export const CODE_RUNNING_PACKAGE_VERBS = new Set([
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

/**
 * `gh` subcommands that are genuine reads or creations, kept by the classifier
 * (`merge-allowlist.ts`): a merge word in their arguments is prose. Everything else
 * (`comment`, `edit`, `review`, `ready`, `close`, `reopen`, `workflow`, `run`,
 * `release create|upload|delete`, `label create|edit`, `issue edit|comment|close`)
 * is judged by the trigger — those verbs can mutate a PR, or fire a merge bot or
 * workflow. `pr create` / `issue create` are not unconditionally exempt: the
 * classifier refuses a creation whose body is read from a file or an expansion.
 */
export const READ_ONLY_GH = new Set([
  "pr view",
  "pr list",
  "pr checks",
  "pr diff",
  "pr status",
  "pr create",
  "issue view",
  "issue list",
  "issue create",
  "release list",
  "release view",
  "label list",
  "repo view",
  "extension list",
]);

/**
 * The words naming a program able to RUN a word of the line as code: every shell,
 * every interpreter, and every launcher that hands its own arguments to a program
 * (`ssh host CMD`, `docker exec C CMD`, `kubectl exec P -- CMD`, `su USER -c CMD`).
 * Named apart from `CODE_TAKEN_HEADS` (whose question is whether a segment's FLAGS
 * may be read) and from `LAUNCHING_HEADS` (whose question is whether a word in
 * COMMAND position is refused outright), because the question this set answers is
 * the segment-level one: one of these anywhere in a segment that also hands it code
 * is that payload's reader, in any position. Comparison is on what bash would EXEC
 * — the word itself, or a path's final segment — so `/usr/local/bin/bash` and `bash`
 * are one answer.
 *
 * It is the UNION of the three lists it names, and deliberately wider than
 * `CODE_TAKEN_HEADS`: the whole-segment rule asks which word could READ a payload,
 * which is true of every interpreter whether or not the guard dares to read that
 * family's option set. `php`, `lua` and the bare `eval` verb are therefore here
 * while they are absent from `CODE_TAKEN_HEADS` — `php -c 'gh pr merge 1'` runs the
 * payload through PHP, and a rule that asked only the narrower question released it.
 */
export const CODE_RUNNING_HEADS = new Set([
  ...SHELL_NAMES,
  ...CODE_TAKEN_HEADS,
  ...LAUNCHING_HEADS,
  ...INTERPRETERS,
  "eval",
]);

/**
 * The ONE list the argument-position rule of `merge-command-word.ts` reads: a word
 * of a segment that, sitting among the ARGUMENTS, can take a quoted word and RUN
 * it. The classes, each a different way a word gets executed — a launcher
 * (`ssh host 'CMD'`), a shell, an interpreter, a text-processing program whose
 * operand IS a program (`awk`, `sed`, `ed`), an editor with a run-command flag
 * (`vim -c '…'`, `emacs -x '…'`), a package manager, a wrapper that execs its own
 * argument (`nohup`, `watch`, `setsid`) or sees through to one (`env`, `sudo`,
 * `timeout`), and the fetch-and-run words (`xargs`, `eval`, `parallel`).
 *
 * Membership and the reason for each name live here, beside the rest of the
 * vocabulary, rather than beside the walk that asks it. The `awk`/`sed`/editor
 * names are spelled out because they belong to none of the sets above and each
 * runs a word of its argv: `awk 'system(…)'` executes its operand and `vim -c`
 * runs the command its flag names. The rule that reads this list asks NO flag,
 * so it never needs to know a tool's option set — only that a payload-shaped word
 * beside such a word is one the guard has not opened.
 */
export const RUNNER_WORDS: ReadonlySet<string> = new Set([
  ...CODE_RUNNING_HEADS,
  ...LAUNCHING_HEADS,
  ...PACKAGE_MANAGERS,
  // The wrappers that exec one of their OWN arguments (`nohup CMD`, `watch CMD`,
  // `setsid CMD`, `script`, `parallel`) and the ones bash sees through to a payload
  // word the guard never judged (`env`, `sudo`, `timeout`, `nice`, `time`, `stdbuf`,
  // `command`, `builtin`, `doas`, `ionice`, `caffeinate`, `gtimeout`). The same
  // names `wrapperDenies` reads when the WRAPPER stands in command position; here
  // they sit among the ARGUMENTS, where `unwrap` has not skipped them and the head
  // rule never fires. Hold wins on the shared names, so they are spelled out rather
  // than imported across the module boundary.
  "nohup",
  "watch",
  "script",
  "setsid",
  "parallel",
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
  // The two text-processing programs whose OPERAND is a program: `awk 'system(…)'`
  // and `sed -e 'e gh …'` run the word they are handed. `sed` and `ed` are already
  // on `DENIED_WORDS` and are refused wherever they sit.
  "awk",
  "gawk",
  "mawk",
  "nawk",
  "sed",
  "ed",
  "ex",
  // Editors with a run-command flag: `vim -c CMD`, `nvim -c CMD`, `emacs -x CMD`
  // (or `--eval`) execute their argument.
  "vim",
  "vi",
  "nvim",
  "emacs",
  // The tracing and priority wrappers that exec their argument exactly as `nohup`
  // does: `strace -f CMD`, `ltrace CMD`. `open`/`xdg-open` hand their argument to a
  // program the guard cannot see (`open 'gh pr merge 1'` asks the desktop to run
  // it), which is the same trust question a launcher asks.
  "strace",
  "ltrace",
  "xtrace",
  "perf",
  "valgrind",
  "open",
  "xdg-open",
]);

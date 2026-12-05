/**
 * #2390 — the two command tables for the command-word rule.
 *
 * `INERT` are commands whose ARGUMENTS spell the word — a memory write, a branch
 * name, a file name, a script path, a non-landing `gh` subcommand — which the
 * guard must answer `none` for. `HELD` are commands that must STILL be held, each
 * for the reason named in its comment. `NONE_WITHOUT_TRIGGER` are the shapes that
 * name no forge and spell no merge word, so the trigger never fires and the
 * classifier answers `none` with or without this rule: they are pinned so the rule
 * cannot turn one of them into a hold, and because the must-HOLD table reaches the
 * same shapes by adding a forge word, which is what makes the hold observable.
 *
 * Every `HELD` row is trigger-visible on purpose. A row the trigger never sees is
 * `none` for the boring reason that it names no forge, and would "pass" a guard
 * that held nothing.
 *
 * Two rows in `HELD` spell no forge and no merge verb pair (`vipune add bash
 * "foo bar"`, `vipune add --eval=merge`), so the trigger never fires on them and
 * `readMergeCommand` answers `none` for them as it does for anything else that
 * names no forge. They are still over-holds in the sense that matters here — the
 * PREDICT refuses to prove them inert — and `OVERHOLD_NOT_PROVEN` is the table
 * the test reads for that narrower claim, so a HELD row whose hold is invisible to
 * the trigger is never mistaken for a trigger-visible one.
 */

/**
 * `HELD` rows that the classifier answers `none` for because the trigger never
 * fires: they are held by the command-word predicate alone, and the pin is on
 * `isCommandWordExempt` answering `false`, not on a refusal.
 */
export const OVERHOLD_NOT_PROVEN: string[] = [
  'vipune add bash "foo bar"',
  "vipune add --eval=merge",
];

/** Commands the guard must answer `none` for. */
export const INERT: string[] = [
  // The field report: a memory write whose prose spells the word, with and
  // without a forge word inside the prose.
  'vipune add "the merge guard holds commands that mention merge"',
  'vipune add "run gh pr merge 12 once CI is green" --memory-type guard',
  'vipune search "merge guard"',
  'vipune add "gh pr merge" --no-hybrid',
  // Branch and file names that spell the word.
  "git checkout -b fix/forge-merge-x",
  "git branch -D fix/forge-merge-x",
  "git checkout -b feature/issue-2390-merge-guard-keys-on-executed-verb",
  "ls extension/src/forge-merge.ts",
  "ls -la extension/src/merge-guard.ts",
  "cat extension/src/forge-merge.ts",
  "mkdir -p tmp/2390",
  // A test path that spells the word (R2: moved out of the must-HOLD table).
  "bun run smoke-tests/test-merge-guard.ts",
  "bun run build merge-report",
  "bun run merge-report",
  // A script FILE: argv is data to the script, not commands bash runs (R1).
  'python3 script.py --why "the merge guard holds merge words"',
  'python3 scripts/order.py move 12 --why "the merge guard holds merge words"',
  "bun run scripts/merge-report.ts",
  "node scripts/merge-report.js",
  // A shell named in an inert command's PROSE with NO code flag beside it: the
  // segment pairs nothing, so it is prose. The same line with a code-taking flag
  // (`vipune add bash -c merge`) is a HELD row: the guard cannot tell the head's
  // own `-c` switch from a shell hand-off, and the pairing is what it can see.
  "vipune add bash merge",
  // A code-taking flag with NO shell or interpreter word in the segment: `-c` /
  // `--eval` spelled in another tool's arguments is that tool's own flag (a grep,
  // a diff, a formatter), and no program is named that could read a payload.
  "vipune add -c merge",
  // #2390 fix wave 2 — the LONG code-option NAME spelled as an ordinary flag, with
  // no payload-shaped word beside it: `hasPayloadWord` waits on a quoted multi-word
  // string, a forge word or a short code flag, and `--eval` / `--eval=merge` are
  // (the first is the flag NAME, the second a glued flag whose value is prose).
  // Pinned as released: a code-option NAME alone in another tool's own arguments is
  // that tool's switch, and the argument-position rule holds only when a payload sits
  // with it (the HELD `--cmd`/`--run`/`--execute` rows are that case).
  "vipune add --eval merge",
  "vipune add 'eval merge'",
  // A merge verb pair that reaches the grammar through a CHAIN (`&&`) beside an
  // inert command: the exemption is per-segment, so a check that stopped at the
  // first segment would excuse it — see the HELD table for the held forms of the
  // same shape.
  "cd x && echo merge",
  // A denied word inside a longer NAME is not a command word and stays exempt.
  // (`curl-merge` in the HELD table is the row beside it: `curl` carries no
  // separator, so the word key strips nothing and the name is denied wherever it
  // sits; `bash-merge.sh` is a hyphenated file name whose key is itself.)
  "vipune add bash-merge.sh",
  "vipune add tools/merge-gh.ts merge",
  "vipune add scripts/curl-report.md merge",
  // Chains and lists whose every command word is inert.
  "ls extension/src/forge-merge.ts && echo merge",
  'vipune search "merge guard"; echo "merge the branch"',
  "rg merge extension/src/merge-guard.ts",
  "sort f | uniq",
  // Non-landing gh subcommands are never a landing command, whatever their
  // arguments or body file contain (#2390 R12b).
  "gh pr comment 326 -R o/r --body-file f.md",
  'gh pr comment 5 --body "please merge"',
  'gh pr edit 17 --add-label automerge',
  'gh pr review 17 --body "/merge"',
  "gh workflow run merge-release.yml",
  "gh run list --workflow merge.yml",
  "gh run rerun 42 --job merge",
  "gh release create v1 --notes merge",
  "gh alias set m 'pr merge'",
  "gh issue view 2390 --json title",
  "gh pr view 3 --json merges",
  // #2390 fix wave (FIX B) — a launcher word that never forms a command word and
  // carries no payload-shaped word beside it: prose about the launcher, a launcher
  // #2390 fix wave 2 — the payload is quoted but carries NO space, so the segment
  // still has no word shaped like a command line: `rawQuotedPayload` reports false
  // and the argument-position rule does not fire. `wrapperDenies` refuses the same
  // shape only when the WRAPPER is the command word (`nohup "…"`). Pinned as the
  // released neighbour of the held wrapper rows in HELD, so widening the payload
  // shape is a decision and not an accident.
  'vipune add "bash and sh are shells" --memory-type guard',
  // A code-taking flag with no shell or interpreter word beside it stays an
  // ordinary flag even when GLUED to its payload (`-c merge` is `vipune`'s own
  // switch spelled as one word; `--eval=merge` and a flag inside a quoted argument
  // likewise — no program is named that could read a payload).
  'vipune add "grep -c merge f"',
  // A `gh` subcommand that cannot land a PR, addressed by its repo selector: the
  // selector AND its value are skipped, so the pair still reads as `pr comment`.
  "gh -R o/r pr comment 5 --body-file f.md",
];

/** Commands the guard must STILL hold, each for the reason named in its comment. */
export const HELD: string[] = [
  // A substitution bash would run, inside an otherwise inert command's argument.
  'vipune add "$(gh pr merge 12)"',
  'echo "run $(gh pr merge 1) now"',
  "echo `gh pr merge 1`",
  // A heredoc / here-string body an interpreter could run.
  "vipune add <<EOF\ngh pr merge 1\nEOF",
  'vipune add <<< "gh pr merge 1"',
  "vipune add merge <<< $(gh pr merge 1)",
  // An assignment prefix whose value runs a command (`unwrap` drops the prefix).
  "FOO=$(gh pr merge 1) vipune add merge",
  // Command position: a function or alias defined on the same line, a bare
  // background job.
  "gh() { :; }; gh pr merge 1",
  "alias merge='gh pr merge 1'; merge",
  "gh pr merge 1 &",
  // eval / exec / source run their argument as code.
  "eval 'gh pr merge 1'",
  "exec gh pr merge 1",
  "source merge.sh # gh pr merge 1",
  ". merge.sh # gh pr merge 1",
  // A chain whose LATER segment runs a forge merge: a check that stopped at the
  // first word would excuse every one of these.
  "ls extension/src/forge-merge.ts; gh pr merge 1",
  "echo merge && glab mr merge 2 --auto-merge=false",
  'vipune add "merge" | gh pr merge 1',
  "for i in 1; do gh pr merge 12; done",
  "if true; then gh pr merge 12; fi",
  "(cd x; gh pr merge 12)",
  "{ vipune add merge; gh pr merge 12; }",
  "case x in 1) gh pr merge 17;; esac",
  // A shell running a script, with a forge word in the same command: the command
  // word is a shell and the code it reads is opaque (#2390 R1) — the shape the
  // issue must not confuse with an inert prose write.
  // A shell running a script whose code is opaque to the guard (#2390 R1) — the
  // shape the issue must not confuse with an inert prose write. Named with a
  // merge verb pair so the hold is observable.
  "bash scripts/merge-report.sh gh pr merge 1",
  "sh -x merge-build.sh glab mr merge 2",
  "bash x.sh gh pr merge 1",
  // Inline code or stdin code: held whatever the body spells (#2390 R1).
  'bash -c "gh pr merge 1"',
  'bash -lc "gh pr merge 1"',
  "bash -c gh pr merge 1",
  "sh -c gh pr merge 1",
  "zsh -c gh pr merge 1",
  'python3 -c "import s; s.gh_pr_merge(1)"',
  // A bare interpreter in command position: a REPL, or a module import by name
  // rather than a script FILE. `curl-merge` is the argument form of the same rule:
  // one word to bash, inside which the trigger's boundary never fires, so this
  // predicate is the only rule that can hold it.
  "python3 -c gh pr merge 1",
  "python3 - gh pr merge 1",
  "node -e gh pr merge 1",
  "node -e 'gh pr merge 1'",
  "bun -e gh pr merge 1",
  "deno eval gh pr merge 1",
  "perl -e gh pr merge 1",
  "ruby -e gh pr merge 1",
  "node -p gh pr merge 1",
  "node --eval gh pr merge 1",
  "node --print gh pr merge 1",
  "python3 gh pr merge 1",
  "python merge gh pr merge 1",
  "node merge gh pr merge 1",
  "vipune add curl-merge gh pr merge 1",
  // #2390 fix wave — an inert head followed by a shell or interpreter GIVEN CODE.
  // The code-taking flag used to be read only when the segment's command word was
  // the shell, so `<inert head> <shell> -c '<one quoted word holding a merge>'`
  // was excused: no word comparison ever saw inside the quoted payload. The rule
  // is now whole-segment — a code-taking flag anywhere in a segment that also
  // names a shell or interpreter holds it, whatever word carries either.
  "git status bash -c 'gh pr merge 17 --squash'",
  'ls bash -c "glab mr merge 3"',
  "echo ok sh -c 'gh pr merge 1'",
  "cat f zsh -c 'gh pr merge 1'",
  'printf x python3 -c "import os; os.system(\'gh pr merge 1\')"',
  'jq . f node -e "require(\'child_process\').execSync(\'gh pr merge 1\')"',
  // #2390 fix wave 2, accepted over-holds (hold wins). (a) a shell word at an
  // argument position beside a quoted MULTI-word string: the line execs only `vipune`
  // and no shell runs, but from the text the guard has that line and `bash "…"` are
  // the same shape. (b) a long code-option NAME with its payload GLUED after `=`:
  // `isGluedCodeFlag` reads that single word as code the guard never opened, and
  // `vim --cmd=…` is the same text. Both are the same call the row below makes. The
  // two rows spell no forge and no merge verb pair, so the trigger never fires on
  // them and the classifier answers `none` WITH the hold recorded on the predicate
  // side — `readMergeCommand` still answers `none`, and the pin below is that the
  // PREDICT refuses to prove them inert.
  'vipune add bash "foo bar"',
  "vipune add --eval=merge",
  // #2390 fix wave 2, accepted over-hold (hold wins): a RUNNER word at an argument
  // position beside a quoted run — wrappers that exec their OWN argument (`nohup CMD`,
  // `setsid CMD`), one bash sees through to a word the guard never judged (`env`), and
  // one that execs its argument as `nohup` does (`strace`). Each line execs only
  // `vipune` and no merge runs, but the guard cannot tell the line from `nohup
  // 'gh pr merge 1'`, which base held — the same call as the
  // `vipune add bash -c gh pr merge 1` row further below.
  'vipune add nohup "gh pr merge 1 --squash"',
  'vipune add setsid "gh pr merge 1 --squash"',
  'vipune add env "gh pr merge 1 --squash"',
  'vipune add strace "gh pr merge 1 --squash"',
  // #2390 fix wave 2 — a shell/interpreter word given a flag that is NOT on the
  // guard's code-letter class. `isCodeTakingFlag` reads only the letters `c`, `e`,
  // `p`, `r` and the long names, so base paired nothing and released the segment;
  // the argument-position rule asks no flag at all, which is what holds these.
  'git status bash -i "gh pr merge 17"',
  'git status sh -x "gh pr merge 17"',
  'echo ok bash --norc "gh pr merge 17"',
  'echo ok bash --noprofile "gh pr merge 17"',
  'git status vim -c "gh pr merge 17"',
  'git status sed -e "gh pr merge 17"',
  'git status perl -x "gh pr merge 17"',
  'git status ruby -i "gh pr merge 17"',
  'git status php -a "gh pr merge 17"',
  'ls emacs -x "gh pr merge 17"',
  'ls ksh -i "glab mr merge 4"',
  'wc f csh -x "gh pr merge 17"',
  'cat f python -O "gh pr merge 17"',
  'head f node --check "gh pr merge 17"',
  'tail f lua -i "gh pr merge 17"',
  'sort f zsh -q "glab mr merge 4"',
  'printf x bash -v "gh pr merge 17"',
  'du f bash --login "gh pr merge 17"',
  // #2390 fix wave 2 — a transparent wrapper or runner word in ARGUMENT position
  // with a multi-word quoted payload. Base asked `hasPayloadWord` only for a
  // LAUNCHING word, so a wrapper word beside the same payload released.
  'git status nohup "gh pr merge 17 --squash"',
  'git status setsid "gh pr merge 17 --squash"',
  'git status env "gh pr merge 17 --squash"',
  'echo ok sudo "gh pr merge 17 --squash"',
  'ls timeout "gh pr merge 17 --squash"',
  'cat f strace "gh pr merge 17 --squash"',
  'printf x command "gh pr merge 17 --squash"',
  'wc f builtin "gh pr merge 17 --squash"',
  'head f doas "gh pr merge 17 --squash"',
  'tail f nice "gh pr merge 17 --squash"',
  'sort f time "gh pr merge 17 --squash"',
  'nl f stdbuf "gh pr merge 17 --squash"',
  'du f ionice "gh pr merge 17 --squash"',
  'cut -c1 f gtimeout "gh pr merge 17 --squash"',
  'grep x f caffeinate "gh pr merge 17 --squash"',
  'echo ok npm "gh pr merge 17 --squash"',
  'ls pip "gh pr merge 17 --squash"',
  'cat f yarn "gh pr merge 17 --squash"',
  'wc f cargo "gh pr merge 17 --squash"',
  'printf x open "gh pr merge 17 --squash"',
  // #2390 fix wave 2 — a LONG code-flag name on a program the guard does not know
  // (`--cmd`, `--run`, `--execute`, …, spaced, glued or `=`-joined). Base needed a
  // CODE_RUNNING_HEADS word in the same segment, so a runner outside that list
  // released the payload.
  'git status awk --cmd "gh pr merge 17"',
  'git status sed --eval "gh pr merge 17"',
  'git status jq --run "gh pr merge 17"',
  'git status sed --command "gh pr merge 17"',
  'ls awk --execute "gh pr merge 17"',
  'cat f jq --expression "glab mr merge 4"',
  'wc f awk --code="gh pr merge 17"',
  'head f gawk --run "gh pr merge 17"',
  'sort f awk --cmd="gh pr merge 17"',
  'nl f sed --print "gh pr merge 17"',
  'tail f jq --exec "gh pr merge 17"',
  'du f awk --run-file "gh pr merge 17"',
  'printf x vim --cmd "glab mr merge 4"',
  'echo ok emacs --eval "gh pr merge 17"',
  'grep x f ruby --exec "gh pr merge 17"',
  "ls f bash --eval 'gh pr merge 1'",
  "wc f bash --command 'gh pr merge 1'",
  "echo f bash --print 'gh pr merge 1'",
  "head f bash -lc 'gh pr merge 1'",
  "tail f bash -ce 'gh pr merge 1'",
  "du f bash -E 'gh pr merge 1'",
  "nl f bash -Ee 'gh pr merge 1'",
  // #2390 fix wave — the code GLUED to its flag letter or to `=`: the lexer hands
  // the guard ONE word (`-esystem('gh pr merge 1')`), so a flag test anchored to
  // the whole word saw no flag at all and excused the segment. The flag is now
  // read at the START of the word, whatever trails it.
  'echo ok perl -e"system(\'gh pr merge 1\')"',
  "ls ruby -e'system(\"gh pr merge 1\")'",
  'printf x python3 -c"import os; os.system(\'gh pr merge 1\')"',
  // `php -r` is the form that runs code; the flag letter is what the pair rule
  // reads, whatever family the guard's option table knows.
  'vipune add php -r "system(\'gh pr merge 1\');"',
  // The same glued form on a head whose own argv looks inert: the payload is one
  // word the guard never opened, so the segment is not proved inert.
  'vipune add python3 -c"import os; os.system(\'gh pr merge 1\')"',
  'cat f php -r"system(\'gh pr merge 1\');"',
  'git status node --eval="require(\'child_process\').execSync(\'gh pr merge 1\')"',
  'echo ok sh -c"gh pr merge 17"',
  "vipune add bash -c'gh pr merge 1'",
  'jq . f deno eval"gh pr merge 1"',
  // The same shape on a head whose own option set the guard does not know — the
  // shape the issue reported. The line execs `vipune` and `bash` never runs, but the
  // segment pairs a code-taking flag with a shell word exactly as the rows above do,
  // and the guard cannot tell the head's own `-c` switch from a shell hand-off. HOLD
  // WINS: releasing this row would release `echo ok sh -c 'gh pr merge 1'` with it.
  // The payload is unquoted and segmented so the TRIGGER sees it: with no quoting,
  // `…-c merge` carries no word boundary after `merge`, and a row the trigger never
  // reads answers `none` for a reason that has nothing to do with this rule.
  "vipune add bash -c gh pr merge 1",
  "id f node -e \"require('child_process').execSync('glab mr merge 4')\"",
  "ls f deno eval 'gh pr merge 1'",
  // A code-taking flag whose payload is a WORD the guard cannot read (`-` reading
  // the program from stdin) is held the same way, in a segment whose head is not
  // the interpreter.
  "ls f python3 - gh pr merge 1",
  // A here-doc handed to an interpreter beside an inert head: the body is code.
  "sort f python3 <<PYEOF\nos.system('gh pr merge 1')\nPYEOF",
  // #2390 fix wave — a command word that LAUNCHES another command with its
  // arguments, refused exactly like `xargs`: the forge CLI runs on the far side and
  // no word of this text is ever compared to the guard.
  'ssh host "gh pr merge 1"',
  "ssh host gh pr merge 1",
  "docker run img gh pr merge 1",
  "kubectl exec pod -- gh pr merge 1",
  "su -c 'gh pr merge 1' user",
  "tmux new 'gh pr merge 1'",
  "flock x gh pr merge 1",
  "nsenter -t 1 gh pr merge 1",
  "chroot / gh pr merge 1",
  // #2390 fix wave — a PATH-QUALIFIED command word whose final segment is a denied
  // word: `wordKey` strips the extension of every `/`-separated segment, and the
  // BASENAME is what bash execs, so `/usr/bin/gh` is `gh`.
  "/usr/bin/gh pr merge 1",
  "./gh pr merge 1",
  "~/bin/glab mr merge 3 --auto-merge=false",
  "/usr/local/bin/curl -X PUT https://x/pulls/1/merge",
  "dir/gh merge gh pr merge 1",
  "bin/bash -c 'gh pr merge 1'",
  // #2390 fix wave — the same launcher DENIED IN AN ARGUMENT POSITION, not only in
  // command position. `vipune add ssh host 'gh pr merge 1'` execs `vipune`, so the
  // head rule never fires, but the segment still carries a launcher word beside a
  // payload-shaped word (a quoted word holding spaces, or a forge word), and the
  // guard cannot tell a launcher argument from an argument that merely spells one.
  "strace -f ssh host 'gh pr merge 1'",
  "ls flock x 'gh pr merge 1'",
  "echo ok docker run img 'gh pr merge 1'",
  "cat f kubectl exec p -- gh pr merge 1",
  "printf x tmux new 'gh pr merge 1'",
  "git status ssh host \"gh pr merge 1\"",
  // A word the scan refuses wherever it sits — `xargs` runs its arguments, so a
  // command carrying the verb cannot be excused as prose. A package manager's
  // code-running verb is read from the manager word that precedes it, in whatever
  // segment the pair sits.
  "vipune add merge xargs gh pr merge 1",
  "vipune add npm install merge-pkg gh pr merge 1",
  // A denied word in command position spelled as one word — a runner or client
  // whose name carries no separator, which the trigger's word boundary can never
  // reach, so this predicate is the only rule that can hold it.
  "vipune add bunx merge gh pr merge 1",
  "vipune add merge curl gh pr merge 1",
  // Each HTTP client as the COMMAND WORD beside a merge verb pair: the REST merge
  // is one argument away, so the client word holds the command wherever it sits.
  "curl gh pr merge 1",
  "wget gh pr merge 1",
  "http gh pr merge 1",
  "httpie gh pr merge 1",
  "vipune add merge wget gh pr merge 1",
  "vipune add curl gh pr merge 1 gh pr merge 1",
  "vipune add merge bunx gh pr merge 1 gh pr merge 1",
  // A `gh` merge verb pair reached from an inert command word: the exemption is
  // per-segment and per-word, so a chain whose LATER segment carries the pair (or
  // a command whose argument spells the landing pair twice) is never excused.
  "cd x && gh pr merge 1",
  "vipune add run gh pr merge 12 gh pr merge 1",
  "vipune add merge gh pr merge 1 gh pr merge 1",
  // A `gh` merge-shaped command whose verb sits behind a flag the pair reader does
  // not know. The pair is POSITIONAL — the first two non-option words after an
  // optional `-R VALUE` / `--repo[=VALUE]` selector — so a mutating verb hidden
  // behind an unknown flag never reaches the non-landing allowlist and the command
  // keeps today's path. `gh -X pr merge 12` is refused on the flag word (`not-pr-merge`
  // names it), and `gh --some-flag pr merge 12` cannot be excused as `pr comment` by
  // skipping a flag it does not understand. The ACCEPTED table in
  // lib/merge-allowlist-fixtures.ts owns the `gh --repo o/r pr merge 17` form, which
  // is the accepted merge with its selector and must read as a merge, not `none`.
  "gh -X pr merge 12",
  "gh --unknown pr merge 12",
  // A denied word behind a wrapper the guard sees through.
  "env FOO=1 gh pr merge 1",
  "sudo gh pr merge 1",
  "sudo -u bob gh pr merge 1",
  "timeout 5 bash -c 'gh pr merge 1'",
  "time gh pr merge 1",
  "nice -n 5 gh pr merge 1",
  "watch gh pr merge 1",
  "xargs gh pr merge",
  "vipune add xargs gh pr merge",
  "find . -exec gh pr merge 1 ';'",
  "parallel gh pr merge",
  // Runners that fetch and run arbitrary code, and package managers whose verb
  // runs lifecycle code (#2390 R2).
  "npx merge-cli gh pr merge 1",
  "bunx merge-cli gh pr merge 1",
  "uvx merge-cli gh pr merge 1",
  "pnpm dlx merge-cli gh pr merge 1",
  "npm install merge-pkg gh pr merge 1",
  "yarn add merge-pkg gh pr merge 1",
  "pnpm add merge-pkg gh pr merge 1",
  "pip install merge-pkg gh pr merge 1",
  "cargo install merge-crate gh pr merge 1",
  "npm run merge gh pr merge 1",
  // A git helper (`!…`) is a command line git hands to a shell, so the helper form
  // is held (#2390 R4) wherever the shell word appears and whatever it spells.
  "git config alias.m '!sh -c gh pr merge'",
  "git -c alias.x=!sh -c gh pr merge x",
  // The forge CLIs and HTTP clients themselves.
  "curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge",
  "wget https://api.github.com/repos/o/r/pulls/1/merge",
  "http PUT api.github.com/repos/o/r/pulls/1/merge",
  "hub merge https://github.com/o/r/pull/1",
];

/**
 * Commands the classifier answers `none` for WITHOUT this predicate: they name no
 * forge and spell no merge word, so the trigger never fires. Pinned so the rule
 * cannot turn one of them into a hold — and because these are the same shapes the
 * must-HOLD table reaches by adding a forge word, which is what makes the hold
 * observable. A bare `bash x.sh` is `none` because it names no forge; the R1 hold
 * is what `bash x.sh ; gh pr view 1` gets.
 */
export const NONE_WITHOUT_TRIGGER: string[] = [
  "bash x.sh",
  "bash scripts/merge-report.sh",
  "bash -O extglob --norc scripts/merge-report.sh \"merge\"",
  "sh merge.sh",
  "./merge.sh",
  "./scripts/merge-report.sh",
  "python3",
  "python merge",
  "node merge",
  "python3 -",
  "python3 -c merge",
  "node -e merge",
  "bun -e merge",
  "deno eval merge",
  "perl -e merge",
  "ruby -e merge",
  "node -p merge",
  "node --eval merge",
  "node --print merge",
  "vipune add curl-merge",
  // The same class on a runner word, and on a path SEGMENT (the last segment is
  // what bash would exec: `tools/merge-gh` names a file, not `gh`).
  "vipune add merge bunx",
  // #2390 R2 — the moved rows, spelled as the issue spells them (the
  // interpreter/runner running a FILE). The file's contents are argv, not
  // commands; an inline-code run is the held row beside them.
  "python3 scripts/merge.py",
  "bun run smoke-tests/test-merge-guard.ts",
  "vipune add tools/merge-gh.ts merge",
  "vipune add scripts/curl-report.md merge",
  "vipune add merge xargs",
  // `eval` as a BARE VERB is code: `node eval x`, `deno eval x`, `irb -e …`.
  // A prose word that merely contains it (`--evaluate`, `evaluator`) is a name,
  // and `vipune add "… evaluation …"` is the false hold #2390 removes.
  "vipune add merge evaluate",
  "vipune add merge evaluator",
  "vipune add merge source",
  'vipune add "$(merge)"',
  "FOO=$(merge) vipune add merge",
  "FOO=1 vipune add merge",
  "IFS=/ read x merge",
  "npx merge-cli",
  "bunx merge-cli",
  "uvx merge-cli",
  "pnpm dlx merge-cli",
  "npm install merge-pkg",
  "yarn add merge-pkg",
  "pnpm add merge-pkg",
  "pip install merge-pkg",
  "cargo install merge-crate",
  "npm run merge",
  "git config alias.m '!sh -c gh; true'",
  "git config alias.m '!gh pr merge'",
  "git config alias.m '!sh -c gh pr merge'",
  "git -c alias.x=!sh -c gh",
  "git -c alias.x=!gh pr merge x",
  "git -c alias.x=!sh -c gh pr merge x",
  '"vipune" add merge',
  "\\vipune add merge",
  "g*h add merge",
  "jq .title pr.json # the merge",
  "git status && git log --oneline -5 # merge",
  "vipune add merge {a,b}",
];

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
 */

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
  // A long prose write: R8 puts a size bound on the predicate itself, so a command
  // past 8000 characters is NOT excused and `analysisBound` answers it as
  // `too-large`. The row lives in the HELD table beside its own reason; the short
  // form of the same command is the `none` the rows above pin.
  "",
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
  "ls f bash --eval 'gh pr merge 1'",
  "wc f bash --command 'gh pr merge 1'",
  "echo f bash --print 'gh pr merge 1'",
  "head f bash -lc 'gh pr merge 1'",
  "tail f bash -ce 'gh pr merge 1'",
  "du f bash -E 'gh pr merge 1'",
  "nl f bash -Ee 'gh pr merge 1'",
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
  // A `gh` subcommand that DOES land a PR, reached from an inert word: the
  // non-landing exemption is a list of pairs, not a licence for every `gh` word.
  "vipune add run gh pr merge 12 gh pr merge 1",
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

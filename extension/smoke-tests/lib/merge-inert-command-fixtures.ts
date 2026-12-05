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
  // A shell named in an inert command's PROSE: `vipune add bash -c merge` execs
  // vipune with four arguments and `bash` is never the command word. This is the
  // reported false hold; the shell's own file run is the held row beside it.
  "vipune add bash -c merge",
  "vipune add bash merge",
  // A code-taking FLAG is read only in a segment whose command word is a shell or
  // interpreter: `-c` in another tool's arguments is that tool's own flag (a grep,
  // a diff, a formatter), not code.
  "vipune add -c merge",
  "vipune add --eval merge",
  "vipune add 'eval merge'",
  // A denied word inside a longer NAME is not a command word and stays exempt.
  "vipune add bash-merge.sh",
  // Chains and lists whose every command word is inert.
  "ls extension/src/forge-merge.ts && echo merge",
  'vipune search "merge guard"; echo done',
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
  // A long prose write: the bound must not reach an exempt command (R8). Past the
  // size bound on purpose — `readMergeCommand` must still answer `none`, which is
  // what the inert-text write test pins for a heredoc (1559) and what this rule
  // owes the same command spelled as a quoted argument.
  `vipune add "${"the merge guard holds a merge word in its arguments. ".repeat(220)}"`,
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
  // A word the scan refuses wherever it sits — `xargs` runs its arguments, so a
  // command carrying the verb cannot be excused as prose. A package manager's
  // code-running verb is read from the manager word that precedes it, in whatever
  // segment the pair sits.
  "vipune add merge xargs gh pr merge 1",
  "vipune add npm install merge-pkg gh pr merge 1",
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
  "vipune add merge xargs",
  "vipune add merge eval",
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

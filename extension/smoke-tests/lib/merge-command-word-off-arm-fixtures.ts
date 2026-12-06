/**
 * #2390 — the classifier verdicts captured at the base commit, for the off arm.
 *
 * `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD=0` promises today's behaviour byte for
 * byte. A re-derivation of the rule cannot prove that — it can only agree with
 * itself — so the promised verdicts are COMMITTED here, produced from the
 * pre-#2390 classifier, and the off arm is compared against these rows the way
 * `fixtures/forge-read/off-arm-prefix-calls.json` compares a call log. If the off
 * arm and the on arm drift together, this file does not move and the comparison
 * goes red.
 *
 * `BASE_VERDICTS` is every row of the golden tables the classifier reads —
 * ACCEPTED, REFUSED, CODES, EXPANSION_CANARIES, NOT_MERGES, RESIDUAL,
 * GLAB_NO_OPT_OUT — plus the #2390 tables (INERT, HELD, NONE_WITHOUT_TRIGGER,
 * RELEASED_2390), the past-bound prose write and the R11 `timeout` rows; the
 * second field is the `kind`, the third the `reason` code when the row was
 * refused. Produced once from the pre-#2390 classifier and pinned read-only by
 * test-merge-command-word-off-arm.ts.
 */

/**
 * The rows #2390 lists as newly unheld — the only rows the ON arm may answer
 * differently from the capture above. Everything else in `BASE_VERDICTS` must
 * answer base's verdict in both arms, which is what makes the on arm's `none`
 * answers evidence rather than a widening that quietly swallowed a held shape.
 *
 * The list is the issue's own: the acceptance-criteria rows (a `vipune` prose
 * write with and without a forge word in the prose, a branch name, a file path, a
 * test path, a script-file run with a `--why` string), the R2 moves (`bun run
 * smoke-tests/test-merge-guard.ts`, `python3 scripts/merge.py`), the R12b
 * non-landing `gh` subcommands, the R11 `timeout`-wrapped sanctioned merge, and the
 * rows the same classes produced once the tables were written out (a `bash`/`xargs`
 * /`eval` word in an inert command's prose, a path segment that names a denied
 * word, a bare runner or package-manager run that spells no forge).
 */
export const NEWLY_RELEASED: string[] = [
  // The two rows the off arm may also answer differently from the capture — the
  // R11 `timeout` rows, whose wrapper change lives in the classifier and so is not
  // governed by this switch, and the inline-code row the code view now holds in
  // both arms. They are listed here because they are MOVED rows, not releases.
  "timeout 30 gh pr merge 17",
  'python3 -c "import s; s.gh_pr_merge(1)"',
  "timeout 120 gh pr merge 12 --squash --match-head-commit 0123456789abcdef0123456789abcdef01234567",
  // Each moved row appears once below, beside the comment that explains it; the
  // three rows the off arm may also answer differently from the capture (the two
  // R11 `timeout` rows and the inline-code row) are repeated there rather than
  // removed, because the block below is the one that reads as the record of the
  // off-arm difference. `NEWLY_RELEASED.includes` is a set test, so the repeats
  // carry no meaning a reader could mistake for a second row.
  'vipune add "the merge guard holds commands that mention merge"',
  'vipune add "run gh pr merge 12 once CI is green" --memory-type guard',
  'vipune search "merge guard"',
  'vipune add "gh pr merge" --no-hybrid',
  "git checkout -b fix/forge-merge-x",
  "git branch -D fix/forge-merge-x",
  "git checkout -b feature/issue-2390-merge-guard-keys-on-executed-verb",
  "ls extension/src/forge-merge.ts",
  "ls -la extension/src/merge-guard.ts",
  "cat extension/src/forge-merge.ts",
  "mkdir -p tmp/2390",
  "bun run smoke-tests/test-merge-guard.ts",
  "bun run build merge-report",
  "bun run merge-report",
  'python3 script.py --why "the merge guard holds merge words"',
  'python3 scripts/order.py move 12 --why "the merge guard holds merge words"',
  "bun run scripts/merge-report.ts",
  "node scripts/merge-report.js",
  "python3 scripts/merge.py",
  // #2390 fix wave — NOT a release: this shape pairs a code-taking flag with a
  // shell word in one segment, and the guard cannot tell the head's own `-c`
  // switch from a shell hand-off, so it is held. The row lives in HELD.
  "vipune add bash merge",
  "vipune add -c merge",
  "vipune add --eval merge",
  "vipune add 'eval merge'",
  "vipune add bash-merge.sh",
  "vipune add tools/merge-gh.ts merge",
  "vipune add scripts/curl-report.md merge",
  "gh pr comment 326 -R o/r --body-file f.md",
  'gh pr comment 5 --body "please merge"',
  "gh pr comment 5 --body 'we will gh pr merge 12 later'",
  "gh pr edit 17 --add-label automerge",
  'gh pr review 17 --body "/merge"',
  "gh pr review 17 --body '/merge'",
  "gh workflow run merge-release.yml",
  "gh run list --workflow merge.yml",
  "gh run rerun 42 --job merge",
  "gh release create v1 --notes merge",
  "gh alias set m 'pr merge'",
  "gh issue view 2390 --json title",
  "gh pr view 3 --json merges",
  "echo \"gh pr merge 12\"",
  'git commit -m "docs: explain gh pr merge 12"',
  "vipune add merge bunx",
  "vipune add merge xargs",
  "vipune add merge evaluate",
  "vipune add merge evaluator",
  "vipune add merge source",
  "vipune add curl-merge",
  "vipune add merge curl gh pr merge 1",
  "vipune add bunx merge gh pr merge 1",
  "vipune add npm install merge-pkg gh pr merge 1",
  // The R11 wrapper change lives in the classifier and applies to BOTH arms (the
  // switch governs the command-word exemption, not the wrapper), so these rows
  // differ from base in the off arm as well. Pinned as moved rows: the sanctioned
  // wrapped form is recognised, the unsanctioned one keeps base's refusal code.
  // R11: the sanctioned wrapped form is now recognised (base held it for the
  // wrapper). `timeout 30 gh pr merge 17` is likewise recognised now (base held it
  // for the wrapper alone); the unsanctioned wrapped form
  // (`timeout 30 gh pr merge 17 --admin`) keeps base's refusal, unchanged.
  "timeout 30 gh pr merge 17",
  "timeout 120 gh pr merge 12 --squash --match-head-commit 0123456789abcdef0123456789abcdef01234567",
  // #2390 R1 — an interpreter given inline code is a merge command whatever its
  // body spells: base's trigger never fired on a quoted `gh_pr_merge(1)` call
  // (one underscored token, no word boundary), so base answered `none` for a row
  // the issue states must be held. The code view in merge-trigger.ts holds it in
  // both arms; the row is recorded as moved TO the hold side.
  'python3 -c "import s; s.gh_pr_merge(1)"',
];

/** `[command, kind, reason?]` as the classifier answered at the base commit. */
export type BaseVerdict = [string, "none" | "refused" | "merge", string?];

/**
 * Rows 1-221 of the capture. `merge-command-word-off-arm-base-b.ts` holds the rest;
 * `BASE_VERDICTS` at the foot of this file is the one table the test reads.
 */
export const BASE_VERDICTS_A: BaseVerdict[] = [
  ["gh pr merge 17", "merge"],
  ["timeout 120 gh pr merge 12 --squash --match-head-commit 0123456789abcdef0123456789abcdef01234567", "refused", "not-a-forge-command"],
  ["gh pr merge", "merge"],
  ["gh pr merge --squash", "merge"],
  ["gh pr merge 17 --squash --delete-branch", "merge"],
  ["gh pr merge 17 -s -d", "merge"],
  ["gh pr merge 17 -m", "merge"],
  ["gh pr merge 17 --merge --rebase -r", "merge"],
  ["gh pr merge 17 --delete-branch=false", "merge"],
  ["gh pr merge 17 --delete-branch=true --disable-auto", "merge"],
  ["gh pr merge 17 --subject \"fix: a b\" --body-file x.md", "merge"],
  ["gh pr merge 17 --subject 'fix(review): x; y' -b 'z'", "merge"],
  ["gh pr merge 17 -t subj -F body.md -A me@example.com", "merge"],
  ["gh pr merge 17 --subject=x --author-email=a@b.c --match-head-commit abc123", "merge"],
  ["gh pr merge 17 --match-head-commit=abc123", "merge"],
  ["gh pr merge 17 --squash --delete-branch --match-head-commit 0123456789abcdef0123456789abcdef01234567", "merge"],
  ["glab mr merge 17 --squash --auto-merge=false --sha 0123456789abcdef0123456789abcdef01234567", "merge"],
  ["gh pr merge 17 --subject 17", "merge"],
  ["gh -R o/r pr merge 17", "merge"],
  ["gh --repo o/r pr merge 17 --squash", "merge"],
  ["gh --repo=o/r pr merge 17", "merge"],
  ["gh pr merge 17 -R o/r", "merge"],
  ["gh pr merge 17 --squash --repo=my.org/my-repo_1", "merge"],
  ["gh pr merge -R o/r", "merge"],
  ["gh pr \"merge\" 17", "merge"],
  ["gh pr merge '17'", "merge"],
  ["gh p\"r\" m\"erge\" 17", "merge"],
  ["gh pr m'erge' 17", "merge"],
  ["gh pr me\"\"rge 1\"7\"", "merge"],
  ["  gh\tpr  merge   17  ", "merge"],
  ["glab mr merge 12 --auto-merge=false", "merge"],
  ["glab mr merge --auto-merge=false", "merge"],
  ["glab mr merge 12 --squash -d --rebase -y --auto-merge=false", "merge"],
  ["glab mr merge 12 -s --remove-source-branch -r --yes --auto-merge=false", "merge"],
  ["glab mr merge 12 -m \"msg here\" --squash-message s --sha abc --auto-merge=false", "merge"],
  ["glab mr merge -m 17 --auto-merge=false", "merge"],
  ["glab mr merge 12 --message=x --sha=abc --auto-merge=false", "merge"],
  ["glab -R group/sub/proj mr merge 12 --auto-merge=false", "merge"],
  ["glab --repo g/p mr merge 3 --auto-merge=false", "merge"],
  ["glab mr merge 3 -R a/b --auto-merge=false", "merge"],
  ["glab api graphql -f query='mutation { mergeRequestAccept(input: {projectPath: \"g/p\", iid: \"12\"}) { mergeRequest { state } } }'", "refused", "not-pr-merge"],
  ["glab api graphql -f query='mutation { acceptMergeRequest(input: {}) { clientMutationId } }'", "refused", "not-pr-merge"],
  ["gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:\"x\"}) { clientMutationId } }'", "refused", "not-pr-merge"],
  ["$G api repos/o/r/pulls/17/merge -X PUT", "refused", "expansion-command-word"],
  ["\"$GH\" pr merge 17", "refused", "expansion-command-word"],
  ["g\"h\" pr merge 17", "refused", "expansion-command-word"],
  ["node -e \"require('@octokit/rest'); x.pulls.merge({pull_number:17})\"", "refused", "not-a-forge-command"],
  ["gh api graphql -F query=@q.graphql", "refused", "body-indirect"],
  ["gh api graphql --input q.json", "refused", "body-indirect"],
  ["gh api graphql -f query=$Q", "refused", "body-indirect"],
  ["curl -d @body.json https://api.github.com/graphql", "refused", "body-indirect"],
  ["gh pr merge 17 --subject \"feat!: x\"", "refused", "forbidden-char:!"],
  ["gh pr merge 17 --body-file ~/x.md", "refused", "forbidden-char:~"],
  ["cd x && gh pr merge 17", "refused", "forbidden-char:&"],
  ["cd /data/3 && gh pr merge", "refused", "forbidden-char:&"],
  ["git status; gh pr merge 12 --squash", "refused", "forbidden-char:;"],
  ["gh pr merge 17 && gh pr merge 5", "refused", "forbidden-char:&"],
  ["gh pr merge 17 & gh pr merge 5", "refused", "forbidden-char:&"],
  ["gh pr merge 17 &gh pr merge 5", "refused", "forbidden-char:&"],
  ["echo hi\ngh pr merge 17", "refused", "control-or-non-ascii"],
  ["gh pr merge 17\nglab mr merge 5", "refused", "control-or-non-ascii"],
  ["gh pr merge 17\r", "refused", "control-or-non-ascii"],
  ["gh pr merge 17 >/dev/null", "refused", "forbidden-char:>"],
  ["gh pr merge 17>/dev/null", "refused", "forbidden-char:>"],
  ["gh pr merge &>/dev/null 17", "refused", "forbidden-char:&"],
  ["gh pr merge &>>/dev/null 17", "refused", "forbidden-char:&"],
  ["gh pr merge 17 --subject \"fix: a b\" 2>&1 &", "refused", "forbidden-char:>"],
  ["nohup gh pr merge 17 &", "refused", "forbidden-char:&"],
  ["gh pr merge 17 # it's", "refused", "forbidden-char:#"],
  ["echo hi # gh pr merge 17", "refused", "forbidden-char:#"],
  ["gh pr merge 17 | cat", "refused", "forbidden-char:|"],
  ["$(echo x)gh pr merge 9", "refused", "expansion-command-word"],
  ["$(true) gh pr merge 12", "refused", "expansion-command-word"],
  ["`true`gh pr merge 4", "refused", "forbidden-char:`"],
  ["x=$(gh pr merge 17)", "refused", "forbidden-char:$"],
  ["x=`gh pr merge 12`", "refused", "forbidden-char:`"],
  ["echo \"$(gh pr merge 17)\"", "refused", "forbidden-char:$"],
  ["gh pr merge 17 \"$(gh pr merge 5)\"", "refused", "forbidden-char:$"],
  ["gh pr merge 17 $(gh pr merge 5)", "refused", "forbidden-char:$"],
  ["gh pr merge 17 `gh pr merge 5`", "refused", "forbidden-char:`"],
  ["gh pr view \"$(gh pr merge 5)\"", "refused", "forbidden-char:$"],
  ["x=$(y=$(gh api repos/o/r/pulls/17/merge))", "refused", "body-indirect"],
  ["cat <(gh pr merge 5)", "refused", "forbidden-char:<"],
  ["gh pr view 1 >(gh pr merge 5)", "refused", "forbidden-char:>"],
  ["gh pr merge 17 --subject \"$(date)\"", "refused", "forbidden-char:$"],
  ["gh pr merge $PR", "refused", "forbidden-char:$"],
  ["gh pr merge \"$N\"", "refused", "forbidden-char:$"],
  ["gh pr merge 1 $X", "refused", "forbidden-char:$"],
  ["(gh pr merge 17)", "refused", "forbidden-char:("],
  ["{ gh pr merge 12; }", "refused", "forbidden-char:{"],
  ["if true; then gh pr merge 12; fi", "refused", "forbidden-char:;"],
  ["for i in 1; do gh pr merge 12; done", "refused", "forbidden-char:;"],
  ["case x in 1) gh pr merge 17;; esac", "refused", "forbidden-char:)"],
  ["function f { gh pr merge 12; }; f", "refused", "forbidden-char:{"],
  ["sh <<EOF\ngh pr merge 12\nEOF", "refused", "forbidden-char:<"],
  ["cat <<'EOF'\ndon't\nEOF\ngh pr merge 17", "refused", "expansion-command-word"],
  ["bash <<< \"gh pr merge 12\"", "refused", "forbidden-char:<"],
  ["echo gh pr merge 12 | sh", "refused", "forbidden-char:|"],
  ["echo \"gh pr merge 12\" | sh", "refused", "forbidden-char:|"],
  ["printf 'gh pr merge 12' | bash", "refused", "forbidden-char:|"],
  ["echo 17 | xargs -I{} gh pr merge {}", "refused", "forbidden-char:|"],
  ["echo 17 | xargs gh pr merge", "refused", "forbidden-char:|"],
  ["echo gh pr merge 12 > x.sh; sh x.sh", "refused", "forbidden-char:>"],
  ["source <(echo gh pr merge 12)", "refused", "forbidden-char:<"],
  ["bash -c \"gh pr merge 17\"", "refused", "not-a-forge-command"],
  ["bash -c 'gh pr merge 12 --squash'", "refused", "not-a-forge-command"],
  ["bash -c gh pr merge 17", "refused", "not-a-forge-command"],
  ["bash -c gh\\ pr\\ merge\\ 17", "refused", "forbidden-char:\\"],
  ["bash -c gh' pr merge 17'", "refused", "not-a-forge-command"],
  ["sh -c 'glab mr merge 7'", "refused", "not-a-forge-command"],
  ["eval \"gh pr merge 17\"", "refused", "not-a-forge-command"],
  ["eval gh pr merge 17", "refused", "not-a-forge-command"],
  ["eval $\"gh pr merge 17\"", "refused", "forbidden-char:$"],
  ["alias m='gh pr merge'; m 17", "refused", "forbidden-char:;"],
  ["env gh pr merge 17", "refused", "not-a-forge-command"],
  ["env FOO=1 gh pr merge 12", "refused", "not-a-forge-command"],
  ["FOO=1 gh pr merge 12", "refused", "not-a-forge-command"],
  ["GH_REPO=a/b gh pr merge 12", "refused", "not-a-forge-command"],
  ["command gh pr merge 17", "refused", "not-a-forge-command"],
  ["builtin gh pr merge 17", "refused", "not-a-forge-command"],
  ["nice gh pr merge 12", "refused", "not-a-forge-command"],
  ["nice -n 5 glab mr merge 3", "refused", "not-a-forge-command"],
  ["time gh pr merge 12", "refused", "not-a-forge-command"],
  ["sudo gh pr merge 17", "refused", "not-a-forge-command"],
  ["exec gh pr merge 12", "refused", "not-a-forge-command"],
  ["nohup gh pr merge 17", "refused", "not-a-forge-command"],
  ["stdbuf -oL gh pr merge 17", "refused", "not-a-forge-command"],
  ["oo gh pr merge 12 --squash", "refused", "not-a-forge-command"],
  ["! gh pr merge 12", "refused", "forbidden-char:!"],
  ["/usr/bin/gh pr merge 17", "refused", "not-a-forge-command"],
  ["./gh pr merge 17", "refused", "not-a-forge-command"],
  ["GH pr merge 17", "refused", "not-a-forge-command"],
  ["./g pr merge 17", "refused", "not-a-forge-command"],
  ["gh pr MERGE 17", "refused", "not-pr-merge"],
  ["\\gh pr merge 17", "refused", "expansion-command-word"],
  ["gh pr mer\\\nge 17", "refused", "forbidden-char:\\"],
  ["gh pr m$'\\x65'rge 17", "refused", "forbidden-char:$"],
  ["$'\\x67h' pr merge 17", "refused", "expansion-command-word"],
  ["$'\\x67h' pr $'\\x6d\\x65rge' 17", "refused", "expansion-command-word"],
  ["$'\\147\\150' pr $'\\155erge' 17", "refused", "expansion-command-word"],
  ["$'\\u0067h' pr $'\\U0000006derge' 17", "refused", "expansion-command-word"],
  ["gh pr m$\"erge\" 17", "refused", "forbidden-char:$"],
  ["gh pr merge 17 \"unterminated", "refused", "quote-unbalanced"],
  ["gh pr merge '17", "refused", "quote-unbalanced"],
  ["{gh,pr,merge,17}", "refused", "brace-expansion"],
  ["gh pr {merge,view} 17", "refused", "brace-expansion"],
  ["gh pr merge 17 --subject é", "refused", "control-or-non-ascii"],
  ["gh pr merge\u000b17", "refused", "control-or-non-ascii"],
  ["hubcli mr merge 4", "refused", "not-a-forge-command"],
  ["gh api -X POST repos/o/r/issues/5/comments -f body=please merge", "refused", "not-pr-merge"],
  ["gh pr merge https://github.com/o/r/pull/17", "refused", "not-a-number"],
  ["gh pr merge feature/x", "refused", "not-a-number"],
  ["gh pr merge 017", "refused", "not-a-number"],
  ["gh pr merge 0", "refused", "not-a-number"],
  ["gh pr merge 99999999999999999999", "refused", "not-a-number"],
  ["gh pr merge --squash 17", "refused", "extra-command"],
  ["gh pr merge 17 18", "refused", "extra-command"],
  ["gh pr merge 17 --admin", "refused", "unknown-flag"],
  ["gh pr merge 17 --auto", "refused", "unknown-flag"],
  ["gh pr merge --squash --auto", "refused", "unknown-flag"],
  ["glab mr merge 12 --when-pipeline-succeeds", "refused", "unknown-flag"],
  ["glab mr merge 12 --auto-merge", "refused", "unknown-flag"],
  ["glab mr merge 12 --auto-merge=true", "refused", "unknown-flag"],
  ["gh -R -x/y pr merge 17", "refused", "repo-value"],
  ["gh pr merge 17 --squash=true", "refused", "unknown-flag"],
  ["gh pr merge 17 -sd", "refused", "unknown-flag"],
  ["gh pr merge 17 --", "refused", "unknown-flag"],
  ["gh pr merge 17 --subject", "refused", "flag-missing-value"],
  ["gh pr merge 17 --unknown", "refused", "unknown-flag"],
  ["gh pr merge view 17", "refused", "not-a-number"],
  ["gh -R a/b pr merge 17 --repo c/d", "refused", "repo-repeated"],
  ["gh pr merge 17 -R a/b -R a/b", "refused", "repo-repeated"],
  ["gh pr merge 17 -R=a/b", "refused", "unknown-flag"],
  ["gh pr merge 17 -Ro/r", "refused", "unknown-flag"],
  ["gh pr merge 17 --repo=\"o/r;id\"", "refused", "repo-value"],
  ["gh pr merge 17 --repo=", "refused", "repo-value"],
  ["gh pr merge 17 -R", "refused", "repo-value"],
  ["gh -R host/o/r pr merge 17", "refused", "repo-count"],
  ["gh -R o pr merge 17", "refused", "repo-value"],
  ["gh pr --repo o/r merge 17", "refused", "not-pr-merge"],
  ["glab mr merge 3 -R a/b --repo c/d", "refused", "repo-repeated"],
  ["glab mr merge 3 --repo=a/b", "refused", "unknown-flag"],
  ["glab --project o/r mr merge 12", "refused", "not-pr-merge"],
  ["glab mr merge -m", "refused", "flag-missing-value"],
  ["glab mr merge 12 --delete-branch", "refused", "unknown-flag"],
  ["glab pr merge 12", "refused", "not-pr-merge"],
  ["glab mr accept 17", "refused", "not-pr-merge"],
  ["glab mr accept 17 --squash", "refused", "not-pr-merge"],
  ["glab -R g/p mr accept", "refused", "not-pr-merge"],
  ["gh mr merge 12", "refused", "not-pr-merge"],
  ["glab mr merge 12", "refused", "glab-auto-merge"],
  ["glab mr merge", "refused", "glab-auto-merge"],
  ["glab -R g/p mr merge 3", "refused", "glab-auto-merge"],
  ["glab mr merge 12 --squash", "refused", "glab-auto-merge"],
  ["glab mr merge 12 --auto-merge false", "refused", "unknown-flag"],
  ["glab mr merge 12 -m --auto-merge=false", "refused", "glab-auto-merge"],
  ["glab mr merge 12 --sha --auto-merge=false", "refused", "glab-auto-merge"],
  ["glab mr merge 12 --message=--auto-merge=false", "refused", "glab-auto-merge"],
  ["gh api repos/o/r/pulls/12/merge", "refused", "not-pr-merge"],
  ["gh api -X PUT repos/o/r/pulls/17/merge", "refused", "not-pr-merge"],
  ["gh api repos/o/r/pulls/12/merge -X GET", "refused", "not-pr-merge"],
  ["gh api repos/o/r/pulls/12/merge \"-X GET\"", "refused", "not-pr-merge"],
  ["gh api repos/o/r/pulls/12/merge --method GET", "refused", "not-pr-merge"],
  ["gh -R o/r api repos/o/r/pulls/17/merge", "refused", "not-pr-merge"],
  ["glab api /projects/1/merge_requests/12/merge -X PUT", "refused", "not-pr-merge"],
  ["glab api projects/1/merge_requests/17/merge", "refused", "not-pr-merge"],
  ["gh api graphql -f query='mutation { mergePullRequest(input: {pullRequestId: \"x\"}) { clientMutationId } }'", "refused", "not-pr-merge"],
  ["gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'", "refused", "not-pr-merge"],
  ["curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge", "refused", "not-a-forge-command"],
  ["curl -X PUT -H 'PRIVATE-TOKEN: t' https://gitlab.example.com/api/v4/projects/1/merge_requests/2/merge", "refused", "not-a-forge-command"],
  ["wget --method=PUT https://api.github.com/repos/o/r/pulls/1/merge", "refused", "not-a-forge-command"],
  ["http PUT api.github.com/repos/o/r/pulls/1/merge", "refused", "not-a-forge-command"],
  ["hub merge https://github.com/o/r/pull/1", "refused", "not-a-forge-command"],
  ["gh pr merge 17 --subject xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "refused", "too-large"],
  ["gh pr create --title x --body \"gh pr merge 12\"", "refused", "not-pr-merge"],
  ["gh issue create --title x --body \"gh pr merge 12\"", "refused", "not-pr-merge"],
  ["gh pr create --title x --body \"merge\"", "refused", "not-pr-merge"],
  ["gh pr create --title x -b \"merge the branch\"", "refused", "not-pr-merge"],
  ["gh issue create --title x --body=\"please merge\"", "refused", "not-pr-merge"],
  ["echo \"$(gh pr merge 12)\"", "refused", "forbidden-char:$"],
  ["git config alias.m '!gh pr merge 12'", "refused", "not-a-forge-command"],
];

import { BASE_VERDICTS_B } from "./merge-command-word-off-arm-base-b.ts";

/**
 * The capture, as one table. Two files because the whole table is larger than the
 * file-size gate and its rows are captured data, not logic (§12); the off-arm test
 * imports this name and sees one array.
 */
export const BASE_VERDICTS: BaseVerdict[] = [...BASE_VERDICTS_A, ...BASE_VERDICTS_B];

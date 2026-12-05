/**
 * #2390 — rows the merge classifier must answer `none` for, living with the test
 * that asserts them (the inert-write suite's shape: the table sits beside its
 * assertions, not in the shared fixture files the golden tables own).
 */

/** Commands #2390 releases that #962 held, asserted `none` by the inert-write suite. */
export const RELEASED_2390: string[] = [
  // A text the guard used to hold for its prose: a plain echo of merge words, a
  // commit message that explains a merge, an alias definition.
  'echo "gh pr merge 12"',
  'git commit -m "docs: explain gh pr merge 12"',
  "gh alias set m 'pr merge'",
  // Prose naming a non-landing gh subcommand (R12b).
  'gh pr comment 5 --body "please merge"',
  "gh pr comment 5 --body 'we will gh pr merge 12 later'",
  "gh pr edit 17 --add-label automerge",
  "gh pr review 17 --body '/merge'",
  "gh workflow run merge-release.yml",
  "gh run list --workflow merge.yml",
  "gh run rerun 42 --job merge",
  "gh release create v1 --notes merge",
  // A script-file run (R1/R2).
  "python3 scripts/merge.py",
  "bun run smoke-tests/test-merge-guard.ts",
];

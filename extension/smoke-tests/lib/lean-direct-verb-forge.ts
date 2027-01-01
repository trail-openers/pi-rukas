/**
 * lib/lean-direct-verb-forge — the `gh` the verb row puts first on PATH, so PUBLISH can finish.
 *
 * `lib/lean-seed-fixtures.ts:fakeGhDir` answers EVERY `gh` call with one issue JSON. That is enough for
 * `ready`, and it is what makes a run stop at `publish`: the step asks the forge whether the run's branch
 * is already in review, reads `{}` as "no open PR", and then refuses to push a head it cannot put up for
 * review. The row here has to get PAST publish to see what `review` does with a delivered direct head, so
 * the stub answers the four verbs publish and review actually issue, from files the row stages, and says
 * so in its record — a stub that quietly printed the issue body for `gh pr create` would hand the step a
 * PR it never opened.
 *
 * ## Which arm takes which document, and why
 *
 * The `gh` the driver reaches is a SHELL string (`gh pr create --title '…' --head 'x' --body-file
 * /tmp/pr-lean-… --draft`), not argv, so this script receives the whole command line as `$*` and its
 * positionals are `gh`, `pr`, `create`, `--title`, `…` — a prefix match on `$1`/`$2` alone answers
 * `issue view` correctly and then sends `pr create` into the arms that came before it (measured: the
 * first cut of this stub answered every call with the issue body, because `"pr create"` never matched a
 * `case` written against two positionals). The arms below therefore match on the subcommand PAIR and
 * fall through in order, and each answers from the file its own arm names:
 *
 *   - `issue view`   → `issue.json`   (the body `ready` parses its contract from, the title `publish`
 *                                      titles the PR from)
 *   - `pr list`      → `pr-list.json` (`[]` is what puts publish on its CREATE arm)
 *   - `pr view`      → `pr-view.json` (the draft state `createdDraftState` reads back)
 *   - `pr create`    → `pr-create.txt` (a bare URL line — the shape `gh pr create` prints)
 *   - `pr ready`     → no output, exit 0 (the draft/ready toggle has no reply to give)
 *   - anything else  → no output, exit 0
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VERB_ISSUE, VERB_SPEC_BODY } from "./lean-direct-verb-repo.ts";

/** Where the stub records the argv it was called with, one line per call. */
export const GH_CALLS_FILE = "calls.txt";

/** What `gh pr create` answers with: a URL the step reads back as the run's PR. */
export function ghPrUrl(issue: number): string {
  return `https://forge.invalid/o/r/pull/${String(issue)}`;
}

/**
 * Write the stub `gh` into `dir`, answering from the JSON files the row stages beside it.
 *
 * `cat`, never `printf`: a format string swallows the backquotes of a pi-spec fence (measured in
 * `fakeGhDir`'s header), and a stub that quietly deletes the fence tests a run refused for a reason the
 * row never intended. Each arm answers from its own file so a row stages the answer it means; a missing
 * file makes the stub exit non-zero rather than answer with the wrong document.
 */
export function writeVerbGh(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const script = [
    "#!/bin/sh",
    'D="$(dirname "$0")"',
    'printf "%s\\n" "$*" >> "$D/calls.txt"',
    // The subcommand pair, from anywhere in the line: a `gh pr create --title 'pr list' …` must still be
    // recognised as a CREATE, which a positional read of `$2` would get wrong.
    'line="$*"',
    'SUB=""',
    'for arm in "view" "list" "create" "ready"; do',
    '  case " $line " in *" $arm "*) SUB="$arm"; break;; esac',
    "done",
    'ISSUE=no; case " $line " in *" issue view "*) ISSUE=yes;; esac',
    'case "$SUB" in',
    '  view) if [ "$ISSUE" = yes ]; then cat "$D/issue.json"; else cat "$D/pr-view.json"; fi; exit 0;;',
    '  list) cat "$D/pr-list.json"; exit 0;;',
    '  create) cat "$D/pr-create.txt"; exit 0;;',
    "  ready) exit 0;;",
    "  *) exit 0;;",
    "esac",
    "",
  ].join("\n");
  writeFileSync(join(dir, "gh"), script, { mode: 0o755 });
  return join(dir, "gh");
}

/** Stage the four answer documents. */
export function stageGhAnswers(dir: string): void {
  writeFileSync(join(dir, "issue.json"), JSON.stringify(ghIssue()), "utf8");
  // `publish` asks whether the branch is already in review; `[]` is what puts the step on its CREATE arm.
  writeFileSync(join(dir, "pr-list.json"), "[]", "utf8");
  writeFileSync(join(dir, "pr-view.json"), JSON.stringify(ghPr()), "utf8");
  writeFileSync(join(dir, "pr-create.txt"), `${ghPrUrl(VERB_ISSUE)}\n`, "utf8");
  void VERB_SPEC_BODY;
}

/** What the raw `gh issue view … --json body` fallback answers with. */
function ghIssue(): Record<string, unknown> {
  return {
    body: VERB_SPEC_BODY,
    number: VERB_ISSUE,
    title: "retry helper gives up too early",
    state: "OPEN",
    url: `https://forge.invalid/o/r/issues/${String(VERB_ISSUE)}`,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    labels: [],
    author: { login: "t" },
  };
}

/** What `gh pr view` answers with: the draft the step just opened, on the run's branch. */
function ghPr(): Record<string, unknown> {
  return {
    number: VERB_ISSUE,
    title: "work-lean: retry helper",
    body: "",
    state: "OPEN",
    url: ghPrUrl(VERB_ISSUE),
    headRefName: `lean/issue-${String(VERB_ISSUE)}`,
    baseRefName: "main",
    isCrossRepository: false,
    isDraft: true,
    mergeable: "UNKNOWN",
    mergeStateStatus: "UNKNOWN",
    labels: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

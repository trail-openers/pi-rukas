/**
 * lean-direct-prompt — the developer's instructions for the DIRECT attempt.
 *
 * The direct attempt is one plain build against the problem statement, made BEFORE `specify`
 * freezes any test, so the seat is formed without an oracle. Two absences are the whole design:
 * no frozen-tests section (none exist yet, and naming an empty contract would tell the builder to
 * hunt for one) and no `report_blocked` valve (that claim answers "these frozen tests cannot all
 * pass together", a question this seat has no frozen tests to ask). The criteria, scope and issue
 * sections go through the ONE renderers the build, specify and challenge briefs share, so a
 * criterion's wording cannot drift between seats.
 *
 * What the seat may keep is stated here and enforced by the fold (see `lean-direct-fold.ts`): a
 * test file it writes anyway is reverted, so `specify`'s base stays the run's base commit and the
 * frozen path can still run from it.
 */
import { TEST_RUNNER_PLACEHOLDER } from "./lean/config.ts";
import { LEAN_BUILD_ISSUE_LEAD, leanIssueSection } from "./lean/issue-prose.ts";
import { criteriaBlock, scopeBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";

/**
 * The direct seat's scope contract. Each clause bounds something a real builder did; it is prompt
 * text rather than a gate because the cost is the child's time and the reviewer's attention.
 */
export const DIRECT_SCOPE_CONTRACT =
  "**Make the smallest change that implements the problem statement and satisfies every criterion.** Change nothing the issue does not ask for: no guards, validation or handling for callers, inputs or states that cannot occur. Comments say why the code is the way it is, in a line or two. To check your own work, use the project's fast typecheck and lint, and run only the project's EXISTING tests.";

/** The rule the fold enforces, stated once and named so a test can pin it. */
export const DIRECT_TEST_FILE_RULE =
  "**Do not add or edit any test file, and do not touch the project's test directory.** This attempt ships source only: the driver freezes the acceptance tests in a later step, and any test file you write is reverted, so time spent on one is time lost.";

/** The prompt's first line, so a harness and a test can name the seat without paraphrasing it. */
export const DIRECT_PROMPT_LEAD =
  "You are the first attempt at this issue. No acceptance test of this run exists yet and nothing you do is measured against one.";

export interface DirectPromptOpts {
  issue: number;
  spec: PiSpec;
  /** The worktree the child works in. */
  worktree: string;
  /** The project's `verify.test` runner template, if configured — quoted so the seat can run the
   *  project's own suite, never to write a new file with it. */
  testRunner?: string;
  /** The issue body the step read for its own spec parse; rendered by the shared section rules. */
  issueBody?: string;
}

/** Build the kickoff prompt for the direct-attempt child. */
export function directPrompt(opts: DirectPromptOpts): string {
  const runner =
    opts.testRunner === undefined || opts.testRunner.trim() === ""
      ? "No project test runner is configured, so use whatever command runs this repository's existing tests."
      : `The project runs one test file with \`${opts.testRunner}\` — the literal \`${TEST_RUNNER_PLACEHOLDER}\` is replaced by the file's path. Use it to run the project's EXISTING tests, never to add new ones.`;
  const issueSection = leanIssueSection(opts.issueBody, LEAN_BUILD_ISSUE_LEAD, opts.spec.problem);
  return [
    `${DIRECT_PROMPT_LEAD} Implement it as plainly and as well as you can.`,
    "",
    `Issue #${opts.issue}.`,
    "",
    "## The problem",
    "",
    opts.spec.problem,
    "",
    ...(issueSection === "" ? [] : [issueSection, ""]),
    "## The acceptance criteria",
    "",
    criteriaBlock(opts.spec),
    "",
    "## Where you work",
    "",
    `Worktree: \`${opts.worktree}\` — already checked out, and your working directory is already there.`,
    "",
    scopeBlock(opts.spec) +
      [
        DIRECT_TEST_FILE_RULE,
        "",
        "## The runner",
        "",
        runner,
        "",
        "## What you write",
        "",
        "Source files only: the implementation the criteria ask for, and the fixtures an implementation needs.",
        "",
        DIRECT_SCOPE_CONTRACT,
        "",
        "**Do not touch `.pi/`, `.github/`, `.gitmodules` or `CODEOWNERS`** — those decide what the run's verification means, and the parent reverts them. **Do not commit**: leave your changes in the working tree, staged or not, and the parent makes the commit.",
        "",
        "## What you report",
        "",
        "Reply with what you implemented and how you convinced yourself it is right.",
      ].join("\n"),
  ].join("\n");
}

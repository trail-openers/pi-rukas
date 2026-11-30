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
import { leanDirectCompleteFixEnabled } from "./lean-direct-complete-fix-switch.ts";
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

/**
 * The complete-fix scope contract (the switch's default). Bench data showed the smallest-change
 * brief stopping at narrow fixes that passed the seat's own checks and missed the issue's target, so
 * this one asks for the whole fix and has the seat prove it with tests of its own.
 */
export const DIRECT_COMPLETE_FIX_CONTRACT =
  "**Make a complete fix: implement everything the problem statement and every criterion ask for, including each case and behaviour they name.** Change nothing the issue does not ask for: no guards, validation or handling for callers, inputs or states that cannot occur. Comments say why the code is the way it is, in a line or two. **Before you edit, find every place the behaviour lives**: search for the functions, options, messages and names the issue mentions, and read their callers and the modules that implement the same behaviour, because a complete fix often spans several modules. **Then write the implementation** — the source change is the deliverable, and an attempt that ends without one has failed however many tests it wrote. Then check it: a few focused tests of your own for the behaviour the issue describes, and the project's existing tests that cover what you changed, with its typecheck and lint.";

/** The self-test rule that replaces `DIRECT_TEST_FILE_RULE` under the complete-fix brief. */
export const DIRECT_SELF_TEST_RULE =
  "**Check your fix with a few tests of your own (one or two files), then delete them.** Name each test file `test_<topic>` (in the project's own naming style) inside the project's test directory, create no conftest, fixture, snapshot or test-config file, and delete every test file you wrote before you reply. Nothing you write for testing is shipped: the driver reverts any test file left behind, so spend your effort on the implementation the tests prove.";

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
  const completeFix = leanDirectCompleteFixEnabled();
  const noRunner = completeFix
    ? "No project test runner is configured, so use whatever command runs this repository's tests: its existing ones and your own."
    : "No project test runner is configured, so use whatever command runs this repository's existing tests.";
  const runnerUse = completeFix
    ? "Use it to run the project's tests and your own."
    : "Use it to run the project's EXISTING tests, never to add new ones.";
  const runner =
    opts.testRunner === undefined || opts.testRunner.trim() === ""
      ? noRunner
      : `The project runs one test file with \`${opts.testRunner}\` — the literal \`${TEST_RUNNER_PLACEHOLDER}\` is replaced by the file's path. ${runnerUse}`;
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
        completeFix ? DIRECT_SELF_TEST_RULE : DIRECT_TEST_FILE_RULE,
        "",
        "## The runner",
        "",
        runner,
        "",
        "## What you write",
        "",
        completeFix
          ? "Source files: the implementation the criteria ask for, and the fixtures an implementation needs. Delete the test files you wrote to check your fix; any left behind are reverted."
          : "Source files only: the implementation the criteria ask for, and the fixtures an implementation needs.",
        "",
        completeFix ? DIRECT_COMPLETE_FIX_CONTRACT : DIRECT_SCOPE_CONTRACT,
        "",
        "**Do not touch `.pi/`, `.github/`, `.gitmodules` or `CODEOWNERS`** — those decide what the run's verification means, and the parent reverts them. **Do not commit**: leave your changes in the working tree, staged or not, and the parent makes the commit.",
        "",
        "## What you report",
        "",
        "Reply with what you implemented and how you convinced yourself it is right.",
      ].join("\n"),
  ].join("\n");
}

export interface DirectRegressionPromptOpts {
  issue: number;
  spec: PiSpec;
  worktree: string;
  /** The direct gate's own reason: the legs that failed, in their own words. */
  gateReason: string;
}

/** The brief for the ONE fix round a red direct gate buys (`lean-direct-regression-round-switch.ts`). */
export function directRegressionPrompt(opts: DirectRegressionPromptOpts): string {
  return [
    `You implemented issue #${opts.issue}, and the project's own checks now fail on your change. They did not fail before it.`,
    "",
    "## What failed",
    "",
    "The driver ran the project's checks on your commit. Their words:",
    "",
    fenceFor(opts.gateReason),
    opts.gateReason,
    fenceFor(opts.gateReason),
    "",
    "## The problem you are solving",
    "",
    opts.spec.problem,
    "",
    "## The acceptance criteria",
    "",
    criteriaBlock(opts.spec),
    "",
    "## What to do",
    "",
    `Worktree: \`${opts.worktree}\` — your earlier change is committed there, and your working directory is already there.`,
    "",
    "Fix the implementation so the failing checks pass again while the problem stays solved and every criterion still holds. Run the failing checks yourself to confirm. **Do not edit, delete or weaken any existing test**, and do not touch `.pi/`, `.github/`, `.gitmodules` or `CODEOWNERS`. Test files you write to check your fix are reverted. **Do not commit**: leave your changes in the working tree, and the parent makes the commit.",
    "",
    "Reply with what broke and how you fixed it.",
  ].join("\n");
}

/** A backtick fence longer than any backtick run inside `text`, so the text cannot close it. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

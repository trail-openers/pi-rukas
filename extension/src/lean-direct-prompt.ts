/** lean-direct-prompt — the brief of one candidate of the direct step: close to the bare issue, tests welcome. */
import { TEST_RUNNER_PLACEHOLDER } from "./lean/config.ts";
import { leanIssueSection } from "./lean/issue-prose.ts";
import { criteriaBlock, scopeBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";

export const DIRECT_COMPLETE_FIX_CONTRACT =
  "**Make a complete fix: implement everything the problem statement and every criterion ask for, including each case and behaviour they name.** Change nothing the issue does not ask for: no guards, validation or handling for callers, inputs or states that cannot occur. Comments say why the code is the way it is, in a line or two. **Before you edit, find every place the behaviour lives**: search for the functions, options, messages and names the issue mentions, and read their callers and the modules that implement the same behaviour, because a complete fix often spans several modules. **Then write the implementation** — the source change is the deliverable, and an attempt that ends without one has failed however many tests it wrote. Then check it: a few focused tests of your own for the behaviour the issue describes, and the project's existing tests that cover what you changed, with its typecheck and lint.";

export const DIRECT_TESTS_RULE =
  "**Tests are welcome.** Write the ones that show your fix works, inside the project's test directory and in its own naming style. Your tests are judged with your change, and the final step decides what ships.";

export const DIRECT_PROMPT_LEAD =
  "You are one of several engineers attempting this issue independently, each in its own worktree. Implement it as plainly and as well as you can.";

export const DIRECT_ISSUE_LEAD =
  "The issue text below is what the acceptance criteria summarise. Where the criteria are silent it states what to build.";

export const DIRECT_DO_NOT_TOUCH =
  "**Do not touch `.pi/`, `.github/`, `.gitmodules` or `CODEOWNERS`** — those decide what the run's verification means, and the parent reverts them. **Do not commit**: leave your changes in the working tree, staged or not, and the parent makes the commit.";

/** The problem, the issue text and the criteria, as the candidate brief and the final step both render them. */
export function directIssueBlocks(spec: PiSpec, issueBody: string | undefined): string {
  const issueSection = leanIssueSection(issueBody, DIRECT_ISSUE_LEAD, spec.problem);
  return [
    "## The problem",
    "",
    spec.problem,
    "",
    ...(issueSection === "" ? [] : [issueSection, ""]),
    "## The acceptance criteria",
    "",
    criteriaBlock(spec),
  ].join("\n");
}

/** The runner section: the project's runner, or the no-runner sentence. */
export function directRunnerBlock(testRunner: string | undefined): string {
  const runner =
    testRunner === undefined || testRunner.trim() === ""
      ? "No project test runner is configured, so use whatever command runs this repository's tests: its existing ones and your own."
      : `The project runs one test file with \`${testRunner}\` — the literal \`${TEST_RUNNER_PLACEHOLDER}\` is replaced by the file's path. Use it to run the project's tests and your own.`;
  return ["## The runner", "", runner].join("\n");
}

export interface DirectPromptOpts {
  issue: number;
  spec: PiSpec;
  /** The candidate worktree the child works in. */
  worktree: string;
  /** The project's `verify.test` runner template, if configured. */
  testRunner?: string;
  /** The issue body the step read for its own spec parse; rendered by the shared section rules. */
  issueBody?: string;
}

export function directPrompt(opts: DirectPromptOpts): string {
  return [
    `${DIRECT_PROMPT_LEAD}`,
    "",
    `Issue #${opts.issue}.`,
    "",
    directIssueBlocks(opts.spec, opts.issueBody),
    "",
    "## Where you work",
    "",
    `Worktree: \`${opts.worktree}\` — already checked out, and your working directory is already there.`,
    "",
    scopeBlock(opts.spec) +
      [
        DIRECT_TESTS_RULE,
        "",
        directRunnerBlock(opts.testRunner),
        "",
        "## What you write",
        "",
        "Source files and tests: the implementation the criteria ask for, the fixtures it needs, and the tests that show it works.",
        "",
        DIRECT_COMPLETE_FIX_CONTRACT,
        "",
        DIRECT_DO_NOT_TOUCH,
        "",
        "## What you report",
        "",
        "Reply with what you implemented and how you convinced yourself it is right.",
      ].join("\n"),
  ].join("\n");
}

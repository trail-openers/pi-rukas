/** The brief of one attempts-mode developer session. */
import { protectedPromptBlock } from "./lean-direct-prompt.ts";
import { TEST_RUNNER_PLACEHOLDER } from "./lean/config.ts";
import { leanIssueSection } from "./lean/issue-prose.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";
import { requiredOutputContract } from "./required-output-contract.ts";
import type { RequiredOutputItem } from "./required-output-types.ts";

export function attemptPrompt(o: {
  issue: number;
  spec: PiSpec;
  worktree: string;
  testRunner?: string;
  issueBody?: string;
  /** The project's own protected globs (`.pi/work.json` `lean.protectedPaths`), named beside the
   *  built-ins so a session does not spend itself on an edit the fold reverts (#3269). */
  protectedPaths?: readonly string[];
  requiredOutputs?: readonly RequiredOutputItem[];
}): string {
  const protectedLine = protectedPromptBlock(o.protectedPaths);
  const issueSection = leanIssueSection(o.issueBody, undefined, o.spec.problem);
  return [
    `Issue #${String(o.issue)}.`,
    "",
    "## The problem",
    "",
    o.spec.problem,
    "",
    ...(issueSection === "" ? [] : [issueSection, ""]),
    "## The acceptance criteria",
    "",
    criteriaBlock(o.spec),
    "",
    "## What to do",
    "",
    `Your working directory \`${o.worktree}\` holds the code. Make the change the issue asks for, and add tests for it that fail without your change and pass with it, in the project's own test location and naming style.`,
    o.testRunner === undefined
      ? "Use whatever command runs this repository's tests."
      : `The project runs one test file with \`${o.testRunner}\` — the literal \`${TEST_RUNNER_PLACEHOLDER}\` is replaced by the file's path.`,
    "Leave your work in the working directory. Do not push, and do not open a pull request.",
    ...(protectedLine === "" ? [] : [protectedLine]),
    ...(o.requiredOutputs === undefined ? [] : ["", requiredOutputContract(o.requiredOutputs)]),
  ].join("\n");
}

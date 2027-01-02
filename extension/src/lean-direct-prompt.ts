/** lean-direct-prompt — the briefs of the direct step's two developer children: close to the bare issue, tests welcome. */
import {
  COMMIT_BEFORE_MUTANT_RULE,
  LEAN_CHECKPOINT_RULE,
  MUTANT_RESTORE_RULE,
} from "./developer-mutant-doctrine.ts";
import { TEST_RUNNER_PLACEHOLDER } from "./lean/config.ts";
import { leanIssueSection } from "./lean/issue-prose.ts";
import { criteriaBlock, scopeBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";
import { requiredOutputContract } from "./required-output-contract.ts";
import type { RequiredOutputItem } from "./required-output-types.ts";

/** The rules the child works to, one bullet each. No code checks them: the brief is the rule. */
export const DIRECT_COMPLETE_FIX_CONTRACT = [
  "- **Make a complete change**: every case, name, default, error and behaviour the problem statement and the criteria name. The change is the deliverable: an attempt that ends without one has failed.",
  "- The issue is done when the feature works through every way the repository uses it, not when the lines it names exist. Anything that stops it from working is part of the issue, also when it was there before you and the issue does not mention it: a call to a function, method, constructor or import that does not exist, a name used only in a comment or behind a type-only import, a caller that passes arguments nobody accepts.",
  "- Before you change anything, run the existing tests of every package the issue touches and of the code that uses it, and keep the list of failures. Read each failure down to the line that raises it.",
  '- Never set aside an undefined name, a failed import, a missing attribute or a wrong signature that the feature, its callers or those tests run into as "pre-existing", "unrelated" or "out of scope". Restore what is missing, in the form its callers, comments, documentation and sibling code show. Broken code that the feature never reaches is not yours to repair: name it in your report.',
  "- After your change, call each function and method in the files you touched, and in the files that import them or are imported by them for this feature, with a short script. Importing a module or running a linter does not show that a function works.",
  "- The issue can be older than the code. Make every change it asks for. Where it only takes a rule for granted, as current, unchanged or something to keep, and the repository's documentation, comments or tests state the opposite, the repository was changed on purpose since: keep what it does now, and name the contradiction in your report.",
  "- Take names, error texts and return forms from similar code in the repository.",
  "- Finish with the same tests as at the start, updated only where the issue changes what they assert, and the project's typecheck and lint. Every failure that is left must have a cause outside the repository's code, such as a missing network or package.",
  "- Do not add behaviour that nobody asked for, do not rewrite code that works, and delete your scratch files.",
].join("\n");

/** Tests ship with the change; only weakening them to obtain a green run is forbidden. */
export const DIRECT_TESTS_RULE =
  "**Tests are welcome.** Write them in the project's test directory and in its own style, and they ship with the change. Update an existing test when the issue changes what it asserts. Never delete a test, remove an assertion or skip a test to get a green run: that can hold the change back.";

/** The prompt's first line, so a harness and a test can name the child without paraphrasing it. */
export const DIRECT_PROMPT_LEAD = "You implement this issue on your own.";

/** The finisher's lead: a second child takes over the first child's uncommitted tree and finishes it. */
export const DIRECT_FINISHER_LEAD =
  "A developer has worked on the issue below. Their work is in the current directory, uncommitted (`git status` and `git diff HEAD` show it). Nobody has checked it, and their word that something is out of scope does not count. You take over and finish it. List every requirement of the issue and run the code for each one. Then look for what the developer left broken, following the rules below. Finish what is missing and repair what is wrong. If everything is there and works, change nothing and say so.";

/** A checkpoint may already be on HEAD, so do not describe every handover as uncommitted. */
export const DIRECT_FINISHER_CHECKPOINT_LEAD =
  "A developer has worked on the issue below. Their checkpoint commits, if any, are already on HEAD. Inspect the current directory with `git status` and `git diff HEAD`. Nobody has checked it, and their word that something is out of scope does not count. You take over and finish it. List every requirement of the issue and run the code for each one. Then look for what the developer left broken, following the rules below. Finish what is missing and repair what is wrong. If everything is there and works, change nothing and say so";

export const DIRECT_ISSUE_LEAD =
  "The issue text below is what the acceptance criteria summarise. Where the criteria are silent it states what to build.";

export const DIRECT_DO_NOT_TOUCH =
  "**Do not touch `.pi/`, `.github/`, `.gitmodules` or `CODEOWNERS`** — those decide what the run's verification means, and the parent reverts them.";

/** How many of the project's own protected entries a brief names before it points at the file. */
export const DIRECT_PROTECTED_SHOWN_MAX = 40;

/**
 * The project's own protected list (`.pi/work.json` `lean.protectedPaths`), named beside the
 * built-ins (#3269): the parent reverts an edit to any of them exactly as it reverts `.pi/`, so a
 * child that is not told spends its budget on bytes the fold throws away — and when the issue
 * really asks for such a change, the only useful answer is to say so. `""` with no list of its own.
 */
export function directProtectedLine(paths: readonly string[] | undefined): string {
  if (paths === undefined || paths.length === 0) return "";
  const shown = paths
    .slice(0, DIRECT_PROTECTED_SHOWN_MAX)
    .map((p) => `\`${p.replace(/[`\p{Cc}]/gu, "\u02cb")}\``)
    .join(", ");
  const more =
    paths.length > DIRECT_PROTECTED_SHOWN_MAX
      ? ` (+${String(paths.length - DIRECT_PROTECTED_SHOWN_MAX)} more in \`.pi/work.json\`)`
      : "";
  return `**This project also protects ${shown}${more}** (\`.pi/work.json\` \`lean.protectedPaths\`), and the parent reverts those too. If the issue asks for a change to any protected path, here or above, do not edit it: say so in your reply, naming the file, and a person makes that change.`;
}

/** The brief option for the project's own list: absent when the project wrote none. */
export function projectProtected(paths: readonly string[] | undefined): {
  protectedPaths?: readonly string[];
} {
  return paths === undefined || paths.length === 0 ? {} : { protectedPaths: paths };
}

/**
 * The built-ins and the project's own list as one paragraph, for a brief that carries no
 * {@link DIRECT_DO_NOT_TOUCH} of its own (the gate-fix round, the review's fix round, an attempt);
 * `""` when the project wrote no list, so those briefs read as before for every other project.
 */
export function protectedPromptBlock(paths: readonly string[] | undefined): string {
  const line = directProtectedLine(paths);
  return line === ""
    ? ""
    : `**Do not touch \`.pi/\`, \`.github/\`, \`.gitmodules\` or \`CODEOWNERS\`** — the parent reverts them. ${line}`;
}

/** The problem, the issue text and the criteria. */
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
function directRunnerBlock(testRunner: string | undefined): string {
  const runner =
    testRunner === undefined || testRunner.trim() === ""
      ? "No project test runner is configured, so use whatever command runs this repository's tests: its existing ones and your own."
      : `The project runs one test file with \`${testRunner}\` — the literal \`${TEST_RUNNER_PLACEHOLDER}\` is replaced by the file's path. Use it to run the project's tests and your own.`;
  return ["## The runner", "", runner].join("\n");
}

export interface DirectPromptOpts {
  issue: number;
  spec: PiSpec;
  /** The worktree the child works in: the run's own. */
  worktree: string;
  /** The project's `verify.test` runner template, if configured. */
  testRunner?: string;
  /** The issue body the step read for its own spec parse; rendered by the shared section rules. */
  issueBody?: string;
  /** The project's own protected globs, named beside the built-ins (`directProtectedLine`). */
  protectedPaths?: readonly string[];
  /** Whether the first child left uncommitted changes; checkpoint-only handovers are clean. */
  treeUncommitted?: boolean;
  /** Declared final-report sections for this developer child. */
  requiredOutputs?: readonly RequiredOutputItem[];
}

export function directPrompt(opts: DirectPromptOpts): string {
  return directBrief(DIRECT_PROMPT_LEAD, opts);
}

/** The finisher's brief: the same issue, runner, rules and boundaries, under the takeover lead. */
export function directFinisherPrompt(opts: DirectPromptOpts): string {
  return directBrief(
    opts.treeUncommitted === false ? DIRECT_FINISHER_CHECKPOINT_LEAD : DIRECT_FINISHER_LEAD,
    opts,
  );
}

function directBrief(lead: string, opts: DirectPromptOpts): string {
  return [
    lead,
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
        "The change the criteria ask for, with its tests and the fixtures it needs.",
        "",
        DIRECT_COMPLETE_FIX_CONTRACT,
        "",
        DIRECT_DO_NOT_TOUCH,
        "",
        COMMIT_BEFORE_MUTANT_RULE,
        "",
        LEAN_CHECKPOINT_RULE,
        "",
        MUTANT_RESTORE_RULE,
        "",
        "**Do not push or open a pull request.** The driver folds checkpoint commits into its single commit.",
        ...(directProtectedLine(opts.protectedPaths) === ""
          ? []
          : ["", directProtectedLine(opts.protectedPaths)]),
        "",
        "## What you report",
        "",
        "Reply with what you implemented and how you convinced yourself it is right.",
        ...(opts.requiredOutputs === undefined
          ? []
          : ["", requiredOutputContract(opts.requiredOutputs)]),
      ].join("\n"),
  ].join("\n");
}

/**
 * lean-direct-proof-review-prompt — the one proof reviewer's brief (`lean-direct-proof-review.ts`).
 *
 * The seat is told what it reviews (problem, criteria, the range, the direct gate's own words), where
 * it works (a throwaway tree at the head), and the only thing that counts: a check the DRIVER will run
 * three times, which must fail on an assertion every time. The reply grammar is stated once here and
 * read by `parseProofReply`.
 *
 * Two things scope the seat, because a seat with neither wanders to its bound with no verdict
 * (#3011). **The range**: the run's diff is named as the WHOLE scope, with the criteria as the
 * checklist it reports against, and when the run has no parsable criteria the brief says so and sends
 * the seat to the diff alone — a seat told to judge an unreadable contract against an issue body
 * re-reads the ticket for hours. **The turn budget**: stated in the brief as the very number the
 * dispatch arms the child with (`BudgetOpts.budgetTurns`, `lean/step-budget.ts`), so the prose and the
 * budget-progress steer (`budget-progress.ts`, "turn 20 of 40") cannot tell the seat two different
 * ceilings.
 */
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import { REVIEW_DONE } from "./lean-direct-proof-review-checks.ts";
import { runnerNote, usableRunner } from "./lean-direct-proof-runner.ts";
import { directVerdictOf } from "./lean-roster-no-pass.ts";
import { leanOriginalSplit } from "./lean/issue-prose.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import { specFor } from "./lean/spec-for.ts";
import { renderTestCommand } from "./lean/specify-proof.ts";
import type { ContractSource } from "./lean/state-derived-spec.ts";
import { fenceText } from "./lean/text-fence.ts";

const ISSUE_MAX = 12_000;
const GATE_MAX = 2_000;
const EXAMPLE_CHECK = "tests/test_proof_empty_input.py";

/** Told to every reviewer of a head the `direct` step delivered. */
export const TESTS_NOTE =
  "The change may add and edit tests; that the change adds no test is never a finding by itself. A deleted test, or an edited one that no longer checks behaviour the issue still asks for, is a finding.";

/** An issue is a text from the day it was written; the base may have been changed on purpose since. */
export const ISSUE_AGE_NOTE =
  "The issue can be older than the base. What it takes for granted, as current, unchanged or something to keep, may be a rule the base has since changed on purpose: read the base's documentation, comments and tests of every rule the change turns round. Where they state the opposite of what the issue takes for granted, the base is right: keeping the base's rule is no unmet requirement, and a change that brings the old rule back is a CRITICAL regression, also when a criterion lists the old rule as one to keep. That is the one exception to what the issue and its criteria decide. A rule the issue itself asks to change is not this case: changing it is the work.";

/** The PLANT line, as the reply section states it. */
const PLANT_FORM =
  "PLANT: <criterion id> | <the part, in the issue's words> | <plant file path relative to this tree>";

/** After the findings, the reviewer tests the tests: one break per part, read by `lean-direct-parts.ts`. */
export const PLANT_NOTE = [
  "## Test the tests",
  "",
  "After your findings, test the tests. For each acceptance criterion, split it into its parts, the way the issue says them. First read the change's tests: break first the parts you find no test for, and skip a part a test plainly checks. Break one part of every criterion before a second part of any.",
  "",
  'For each part you choose, break it in the code once: the smallest change that makes that part alone wrong, while the rest of what the code does stays the same. Write the break as a plant file, a NEW JSON file: `{"criterion": "<id>", "file": "<source file>", "old": "<exact text, once in the file>", "new": "<the broken text>", "probe_file": "<a source file of the same package>", "probe": "<path of a new file holding the probe>", "probe_before": "<an exact line of probe_file, optional>"}`. The probe is one `#[cfg(test)] mod probe_<word> { ... }` with nothing outside it: a test that asserts what the part states, passes at the head and fails with the break. It may not read source files. The driver runs it at the head and with the break, then the package\'s own tests with the break.',
  "",
  "Do not break tests, test helpers, test-only code or documents. Name the part in the issue's own words, never in code names. At most six breaks. End each with a PLANT line before the done line; a PLANT line is never a finding.",
  "",
].join("\n");

export function proofReviewPrompt(o: {
  issue: number;
  issueBody: string;
  run: ContractSource;
  base: string;
  head: string;
  directVerify: DirectVerifyRecord | undefined;
  /** The project's `verify.test` template, when it has one. */
  testRunner: string | undefined;
  /** What the run's diff is called by, as one name the seat can read — the merge-base to head
   *  range, resolved once by `proofReviewRange` (`lean-direct-certificate-read.ts`). */
  range: string;
  /** The turn ceiling the dispatch arms the child with — the one source is the arms' `budgetTurns`
   *  (`lean/step-budget.ts`), and the brief may state no other number. Absent means no turns ceiling is
   *  armed, and the brief says nothing about turns rather than naming a number the steer will not print. */
  turnBudget?: number;
  /** Whether a judge runs the breaks: without one the reviewer is not asked to break anything. */
  plants?: boolean;
}): string {
  const example = renderTestCommand(
    usableRunner(o.testRunner) ?? "python -m pytest -q {file}",
    EXAMPLE_CHECK,
  );
  const read = specFor(o.issueBody, o.run);
  const contract = read.ok
    ? `## Problem\n\n${fenceText(read.spec.problem, ISSUE_MAX)}\n\n## Criteria\n\n${criteriaBlock(read.spec)}`
    : "## Problem\n\nThe issue below states it; it carries no parsable criteria block.";
  // The seat's whole scope, in one heading. The criteria ARE the checklist; with none parsable the
  // brief says so outright and sends the seat to the diff alone, so it never hunts a contract that
  // does not exist (the fallback wording the contract block above already states rides below).
  const scope = read.ok
    ? `Your scope is the run's diff \`${o.range}\` and nothing else: the change is judged against the criteria above, and every finding names the criterion it holds the change to, or the behaviour outside the issue's scope it keeps working.`
    : `Your scope is the run's diff \`${o.range}\` and nothing else. The run has no parsable criteria, so review the diff alone: judge it against the problem as the issue states it, and write no check for behaviour the issue never asked for.`;
  const turns =
    o.turnBudget === undefined
      ? undefined
      : `## Turn budget\n\nYou have ${String(o.turnBudget)} assistant turns. The driver steers you as you approach them; when it does, write your findings and end your turn.`;
  const gate =
    o.directVerify === undefined
      ? "The direct step recorded no gate verdict for this head."
      : `Verdict: **${directVerdictOf(o.directVerify)}**.\n\n${fenceText(o.directVerify.reason, GATE_MAX)}`;
  // The person's original request is background, never the issue the change is judged against: it leaves
  // the issue text and follows it under its own lead (`lean/issue-prose.ts`, rule 5).
  const { rest: issueText, background } = leanOriginalSplit(o.issueBody);
  return [
    `You are the one reviewer of a delivered change for issue #${String(o.issue)}. Nothing you claim counts unless a check you write proves it.`,
    contract,
    `## Issue\n\n${fenceText(issueText, ISSUE_MAX)}`,
    ...(background === "" ? [] : [background.trimEnd()]),
    `## The change\n\n${scope}\n\nRead it with \`git diff ${o.base}..${o.head}\`. Your working directory is a throwaway copy of the head, not the run's tree: nothing you write here ships.`,
    ...(turns === undefined ? [] : [turns]),
    `## The direct step's own gate\n\n${gate}`,
    [
      "## Your job",
      "",
      "Find the defects in this change that are real: the change does not do what the problem and criteria ask, or it breaks behaviour that worked before. For EACH defect you believe is real, write a check — a test file in this tree, in the project's own test style — that fails at this head because of the defect and would pass once it is fixed.",
      "",
      ...(o.directVerify === undefined ? [] : [TESTS_NOTE, ""]),
      "A regression is behaviour that worked at the base and that the problem and criteria neither ask to change nor make obsolete. A check that asserts the old behaviour of something the issue asks to change, or that demands behaviour the problem and criteria do not ask for, is not a finding: it is red at the head and green at the base because the change did what was asked.",
      "",
      `${ISSUE_AGE_NOTE} Prove it with a check of what the base does.`,
      "",
      `Write each check as a NEW file: never edit an existing file (a test or source file git already tracks is not a check and is refused), and name it in your finding by its path relative to the tree root, not an absolute path.${runnerNote(o.testRunner, EXAMPLE_CHECK)} Example: FINDING: HIGH | ${EXAMPLE_CHECK} | ${example} | parse("") raises instead of returning []`,
      "",
      "The driver, not you, then runs each check's command from this tree's root, three times, with a timeout, on the head as committed: the tree is reset and cleaned first, so every file you changed or created other than the check files your findings name is gone, untracked and ignored files included. The command must run the check file you name. A finding counts only when all three runs fail on an assertion; the driver then runs the check once more at the base commit (the start of the range above), and a check that PASSES there is reported as a proven regression, one that fails there too as red at the base. Every finding is reported; a proven CRITICAL or HIGH finding holds the change back, and every other finding is listed in the PR and the change ships. A check that fails to import, collect, compile or set up, times out, or passes, proves nothing and is reported as unproven. The driver knows an assertion only by its form in the output, so fail with the language's own assertion (`node:assert`, pytest's `assert`, `expect`) or print `AssertionError: <what is wrong>` before a non-zero exit: a message of your own with exit 1, or another thrown error, proves nothing. Run each check here and see that line before you name it. Do not edit source files, do not commit, do not push.",
      "",
      "Severity: imagine the change merged and the project used every day by its users and their agents. CRITICAL: the issue's main purpose is not reached in the case it was written for, or something used every day no longer works, or data, credentials or a protection are lost on a path that is really taken. HIGH: somebody meets the defect in that everyday use without trying. MEDIUM or LOW, however well proven: a rare option or spelling, malformed input, a race, a limit nobody reaches, a side case the issue mentions in passing, wording. A guard on the commands the project's own agents run is there against mistakes, so ask who writes the spelling it misses: one an agent writes in ordinary work (a pipe, `&&`, `bash -c`, a heredoc) keeps its severity, and one that somebody would have to build to get past the guard (`eval` of a built string, a command name kept in a variable, a shell nobody here uses) is MEDIUM, also when the base caught it, unless the issue asks for that spelling. This is for no other filter: one that reads untrusted input, keeps a credential from leaking or is documented as a security boundary is judged by what gets through. The claim names what the check protects: the sentence of the problem or criteria it holds the change to, or the behaviour outside the issue's scope it keeps working. Report at most six findings, the most serious first. No defect you can prove is a valid answer.",
      "",
      ...(read.ok && o.plants === true ? [PLANT_NOTE, ""] : []),
      "## Reply",
      "",
      "End your reply with one line per finding, then the done line as the very last line. Write each line exactly as shown: no bullet, bold or backticks, and no `|` inside the path or the command. A line the driver cannot read makes the whole review unreadable. A reply that reaches your turn budget without the done line reports nothing, so report what you have before it runs out.",
      "",
      "FINDING: <CRITICAL|HIGH|MEDIUM|LOW> | <check path relative to this tree> | <command that runs it from this tree's root> | <one-line claim>",
      ...(read.ok && o.plants === true ? [PLANT_FORM] : []),
      REVIEW_DONE,
      "",
      `With no findings, reply with \`${REVIEW_DONE}\` alone on its last line.`,
    ].join("\n"),
  ].join("\n\n");
}

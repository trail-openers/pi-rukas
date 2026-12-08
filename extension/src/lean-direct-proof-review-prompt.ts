/**
 * lean-direct-proof-review-prompt — the one proof reviewer's brief (`lean-direct-proof-review.ts`).
 *
 * The seat is told what it reviews (problem, criteria, the range, the direct gate's own words), where
 * it works (a throwaway tree at the head), and the only thing that counts: a check the DRIVER will run
 * three times, which must fail on an assertion every time. The reply grammar is stated once here and
 * read by `parseProofReply`.
 */
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import { REVIEW_DONE } from "./lean-direct-proof-review-checks.ts";
import { runnerNote, usableRunner } from "./lean-direct-proof-runner.ts";
import { directVerdictOf } from "./lean-roster-no-pass.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import { specFor } from "./lean/spec-for.ts";
import { renderTestCommand } from "./lean/specify-proof.ts";
import type { ContractSource } from "./lean/state-derived-spec.ts";
import { fenceText } from "./lean/text-fence.ts";

const ISSUE_MAX = 12_000;
const GATE_MAX = 2_000;
const EXAMPLE_CHECK = "tests/test_proof_empty_input.py";

export function proofReviewPrompt(o: {
  issue: number;
  issueBody: string;
  run: ContractSource;
  base: string;
  head: string;
  directVerify: DirectVerifyRecord | undefined;
  /** The project's `verify.test` template, when it has one. */
  testRunner: string | undefined;
}): string {
  const example = renderTestCommand(
    usableRunner(o.testRunner) ?? "python -m pytest -q {file}",
    EXAMPLE_CHECK,
  );
  const read = specFor(o.issueBody, o.run);
  const contract = read.ok
    ? `## Problem\n\n${fenceText(read.spec.problem, ISSUE_MAX)}\n\n## Criteria\n\n${criteriaBlock(read.spec)}`
    : "## Problem\n\nThe issue below states it; it carries no parsable criteria block.";
  const gate =
    o.directVerify === undefined
      ? "The direct step recorded no gate verdict for this head."
      : `Verdict: **${directVerdictOf(o.directVerify)}**.\n\n${fenceText(o.directVerify.reason, GATE_MAX)}`;
  return [
    `You are the one reviewer of a delivered change for issue #${String(o.issue)}. Nothing you claim counts unless a check you write proves it.`,
    contract,
    `## Issue\n\n${fenceText(o.issueBody, ISSUE_MAX)}`,
    `## The change\n\nThe range is \`${o.base}..${o.head}\`; read it with \`git diff ${o.base}..${o.head}\`. Your working directory is a throwaway copy of the head, not the run's tree: nothing you write here ships.`,
    `## The direct step's own gate\n\n${gate}`,
    [
      "## Your job",
      "",
      "Find the defects in this change that are real: the change does not do what the problem and criteria ask, or it breaks behaviour that worked before. For EACH defect you believe is real, write a check — a test file in this tree, in the project's own test style — that fails at this head because of the defect and would pass once it is fixed.",
      "",
      "A regression is behaviour that worked at the base and that the problem and criteria neither ask to change nor make obsolete. A check that asserts the old behaviour of something the issue asks to change, or that demands behaviour the problem and criteria do not ask for, is not a finding: it is red at the head and green at the base because the change did what was asked.",
      "",
      `Write each check as a NEW file: never edit an existing file (a test or source file git already tracks is not a check and is refused), and name it in your finding by its path relative to the tree root, not an absolute path.${runnerNote(o.testRunner, EXAMPLE_CHECK)} Example: FINDING: HIGH | ${EXAMPLE_CHECK} | ${example} | parse("") raises instead of returning []`,
      "",
      "The driver, not you, then runs each check's command from this tree's root, three times, with a timeout, on the head as committed: the tree is reset and cleaned first, so every file you changed or created other than the check files your findings name is gone, untracked and ignored files included. The command must run the check file you name. A finding counts only when all three runs fail on an assertion; the driver then runs the check once more at the base commit (the start of the range above), and a check that PASSES there is reported as a proven regression, one that fails there too as red at the base. Every finding is reported, and a CRITICAL or HIGH proven regression may be handed on to be fixed. A check that fails to import, collect, compile or set up, times out, or passes, proves nothing and is reported as unproven. Do not edit source files, do not commit, do not push.",
      "",
      "Severity: CRITICAL only for a defect that makes the change wrong for what the issue asks, or that breaks behaviour outside the issue's scope that users rely on; HIGH, MEDIUM, LOW for the rest. The claim names what the check protects: the sentence of the problem or criteria it holds the change to, or the behaviour outside the issue's scope it keeps working. Report at most six findings, the most serious first. No defect you can prove is a valid answer.",
      "",
      "## Reply",
      "",
      "End your reply with one line per finding, then the done line as the very last line. Write each line exactly as shown: no bullet, bold or backticks, and no `|` inside the path or the command. A line the driver cannot read makes the whole review unreadable.",
      "",
      "FINDING: <CRITICAL|HIGH|MEDIUM|LOW> | <check path relative to this tree> | <command that runs it from this tree's root> | <one-line claim>",
      REVIEW_DONE,
      "",
      `With no findings, reply with \`${REVIEW_DONE}\` alone on its last line.`,
    ].join("\n"),
  ].join("\n\n");
}

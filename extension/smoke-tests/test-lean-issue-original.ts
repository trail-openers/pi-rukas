/**
 * smoke-tests/test-lean-issue-original — the original request is background to lean's seats, never authority.
 *
 * A planned body keeps the person's request verbatim in a `pi-original v1` fence. Printed inside the issue
 * text, under a lead that makes the issue text the authority, words from before planning would override a
 * criterion planning settled. The body below has an original that contradicts the contract's one criterion.
 */
import assert from "node:assert";
import { proofReviewPrompt } from "../src/lean-direct-proof-review-prompt.ts";
import { leanIssueSection } from "../src/lean/issue-prose.ts";
import { renderPiSpec } from "../src/lean/spec.ts";

const CRITERION = "the rows keep the order they were read in";
const ASKED = "Sort the rows by name before they are written.";
const contract = renderPiSpec({
  problem: "the export writes rows",
  size: "S",
  criteria: [{ id: "AC1", text: CRITERION, verify: "test" }],
});
const body = [
  contract,
  "",
  "````pi-original v1 id=req-1 sha256=00",
  ASKED,
  "```text",
  "a quoted sample",
  "```",
  "````",
  "",
  "## Outcome",
  "",
  "Export the rows in the order they were read; sorting was dropped in planning.",
  "",
].join("\n");

const shown = leanIssueSection(body);
const issueStart = shown.indexOf("## The issue");
const originalStart = shown.indexOf("## The original request");
const authority = shown.slice(issueStart, originalStart === -1 ? undefined : originalStart);
assert.ok(issueStart !== -1, "(1) the planned prose is still the issue section");
assert.ok(
  !authority.includes(ASKED),
  "(1) the original request is not printed under the issue text's authority lead",
);
assert.ok(
  authority.includes("sorting was dropped in planning"),
  "(1) the planned prose stays authority",
);
const background = shown.slice(originalStart);
assert.ok(originalStart > issueStart, "(2) the original request has a section of its own");
assert.ok(background.includes(ASKED), "(2) the original request is shown verbatim");
assert.ok(/background/.test(background), "(2) its lead calls it background");
assert.ok(/criteria[^.]*win/.test(background), "(2) its lead says the criteria win over it");
assert.ok(!shown.includes("pi-original v1"), "(2) the fence label is not printed");
console.log("  ✓ an original that contradicts a criterion is background, not authority");

const onlyOriginal = leanIssueSection(
  `${contract}\n\n\`\`\`\`pi-original v1\n${ASKED}\n\`\`\`\`\n`,
);
assert.ok(!onlyOriginal.includes("## The issue"), "(3) no issue section without planned prose");
assert.ok(onlyOriginal.includes(ASKED), "(3) the original request is still shown as background");
console.log("  ✓ a body of contract and original shows only the background");

// The proof reviewer prints the body whole under "## Issue" and judges the change against it, so the same
// original must leave that section too, or a check asserting the sort would count as a finding.
const review = proofReviewPrompt({
  issue: 1,
  issueBody: body,
  run: {},
  base: "a".repeat(40),
  head: "b".repeat(40),
  directVerify: undefined,
  testRunner: undefined,
  range: "a..b",
});
const reviewIssue = review.slice(
  review.indexOf("## Issue"),
  review.indexOf("## The original request"),
);
assert.ok(review.includes("## Issue"), "(4) the proof reviewer still gets the issue");
assert.ok(
  !reviewIssue.includes(ASKED),
  "(4) the proof reviewer's issue section does not carry the original request",
);
assert.ok(
  reviewIssue.includes("sorting was dropped in planning"),
  "(4) the planned prose stays the proof reviewer's issue",
);
const reviewBackground = review.slice(review.indexOf("## The original request"));
assert.ok(
  reviewBackground.includes(ASKED) && /background/.test(reviewBackground),
  "(4) the proof reviewer sees the original request as background",
);
console.log("  ✓ the proof reviewer reads the original as background, not as the issue");

console.log("✓ test-lean-issue-original");

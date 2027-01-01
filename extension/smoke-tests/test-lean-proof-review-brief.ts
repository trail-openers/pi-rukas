/**
 * The proof reviewer's brief separates a regression from the change the issue asks for.
 *
 * A check that is red at the head and green at the base proves only that behaviour changed. When the
 * issue asks for that change, or the check demands behaviour the issue never asked for, the finding is
 * the reviewer's misreading, and a HIGH or CRITICAL one that passes at the base withholds a correct head from landing.
 */
import { DIRECT_COMPLETE_FIX_CONTRACT } from "../src/lean-direct-prompt.ts";
import {
  ISSUE_AGE_NOTE,
  TESTS_NOTE,
  proofReviewPrompt,
} from "../src/lean-direct-proof-review-prompt.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const brief = proofReviewPrompt({
  issue: 1,
  issueBody: "",
  run: {},
  base: "a".repeat(40),
  head: "b".repeat(40),
  directVerify: undefined,
  testRunner: undefined,
});

// The direct step's reviewer gets the test-editing note; an adopted head does not.
const direct = proofReviewPrompt({
  issue: 1,
  issueBody: "",
  run: {},
  base: "a".repeat(40),
  head: "b".repeat(40),
  directVerify: { verdict: "green", reason: "ok" } as never,
  testRunner: undefined,
  range: "a..b",
});
assert(direct.includes(TESTS_NOTE), "a direct head's reviewer gets the test-editing note");
assert(
  direct.includes(ISSUE_AGE_NOTE) && brief.includes(ISSUE_AGE_NOTE),
  "every reviewer is told that the issue can be older than the base",
);
assert(
  ISSUE_AGE_NOTE.includes("A rule the issue itself asks to change is not this case") &&
    DIRECT_COMPLETE_FIX_CONTRACT.includes("Make every change it asks for. Where it only takes"),
  "a change the issue asks for is never turned down because the base states the old rule",
);
assert(!brief.includes(TESTS_NOTE), "an adopted head's reviewer is not given the direct note");

assert(
  brief.includes(
    "A regression is behaviour that worked at the base and that the problem and criteria neither ask to change nor make obsolete.",
  ),
  "the brief defines a regression as behaviour the issue does not ask to change",
);
assert(
  brief.includes(
    "A check that asserts the old behaviour of something the issue asks to change, or that demands behaviour the problem and criteria do not ask for, is not a finding",
  ),
  "the brief rules out the requested change and an unrequested demand as findings",
);
assert(
  !brief.includes("or existing behaviour regresses"),
  "CRITICAL is not defined as any regression",
);
assert(
  brief.includes(
    "HIGH: somebody meets the defect in that everyday use without trying. MEDIUM or LOW, however well proven: a rare option or spelling",
  ),
  "HIGH is a defect met in everyday use; a rare one is MEDIUM or LOW",
);
assert(
  brief.includes(
    "one an agent writes in ordinary work (a pipe, `&&`, `bash -c`, a heredoc) keeps its severity, and one that somebody would have to build to get past the guard (`eval` of a built string, a command name kept in a variable, a shell nobody here uses) is MEDIUM",
  ),
  "a guard that misses a spelling built to get past it is MEDIUM, an ordinary one keeps its severity",
);
assert(
  brief.includes(
    "This is for no other filter: one that reads untrusted input, keeps a credential from leaking or is documented as a security boundary is judged by what gets through.",
  ),
  "a filter of untrusted input or of credentials is not meant",
);
assert(
  brief.includes(
    "The claim names what the check protects: the sentence of the problem or criteria it holds the change to, or the behaviour outside the issue's scope it keeps working.",
  ),
  "each finding's claim names what its check protects",
);

process.exit(exit);

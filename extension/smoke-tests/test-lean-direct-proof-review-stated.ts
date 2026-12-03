/**
 * smoke-tests/test-lean-direct-proof-review-stated — a severity-marked prose line beside a grammar
 * finding never disappears, and a truthful "no findings" is read as one.
 *
 *  - (S) beside a grammar finding, a stated one makes the reply unreadable unless it restates a
 *    grammar finding exactly (severity and claim);
 *  - (R) the re-ask answers for each stated line, and what it stood over rides the reason;
 *  - (M) the unambiguous shapes the final review listed, and the ordinary prose beside them;
 *  - (T) truthful no-finding replies are readable, and so is a re-ask over one that lost its done line.
 */
import { parseProofReply, proofReplyEvidence } from "../src/lean-direct-proof-review-checks.ts";
import { reaskProofReply } from "../src/lean-direct-proof-review-reask.ts";
import { REGRESSION_CHECK, direct, invariants, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { CHECK, FINDING, USAGE, seam, withSession } from "./lib/lean-direct-proof-reask-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const V = "FINDING: HIGH | a.sh | sh a.sh | the parser drops `x`";
const W = "FINDING: LOW | b.sh | sh b.sh | the cache is never cleared (HIGH)";
const done = (body: string): string => `${body}\nREVIEW: DONE`;

/** `text` re-asked into `answer`. */
const reasked = (text: string, answer: string) =>
  reaskProofReply(
    { continueSession: async () => ({ ok: true, text: answer, usage: USAGE, ms: 1 }) },
    {
      reviewer: {
        role: "developer",
        ok: true,
        text,
        toolUses: [],
        ms: 1,
        exitCode: 0,
        transcriptPath: "/s.jsonl",
      },
      cwd: "/nowhere",
      writeFence: {} as never,
      budget: { opts: {}, fired: () => undefined } as never,
      role: "proof-reviewer",
      rows: [],
    },
  );

// (S) beside a grammar finding.
const AUTH = "HIGH: auth is bypassed, no check written";
for (const [tag, body] of [
  ["after", `${W}\n${AUTH}`],
  ["before", `${AUTH}\n\n${W}`],
  ["mid-line", `${W}\nAlso, HIGH: auth is bypassed.`],
  ["same severity, another claim", `${V}\n${AUTH}`],
  ["same claim, another severity", `${V}\n- CRITICAL: the parser drops x`],
  ["a restatement with more in it", `${V}\n- HIGH: the parser drops x; auth is bypassed`],
  ["a defect line", `${V}\nDefect 2 (HIGH): auth is bypassed`],
] as const) {
  const r = parseProofReply(done(body));
  assert(
    !r.ok && /stated outside the grammar/.test(r.why),
    `(S) ${tag}: unreadable (${JSON.stringify(r)})`,
  );
}
for (const body of [
  `- HIGH: the parser drops x\n${V}`,
  `1. **HIGH** - the parser drops \`x\`.\n\n${V}\n${W}`,
  `Defect 1 (HIGH): the parser drops x\n${V}`,
  `| HIGH | the parser drops x |\n${V}`,
  `CRITICAL: none\nLow risk overall.\n${V}`,
  W,
]) {
  const r = parseProofReply(done(body));
  assert(
    r.ok && r.findings.length === body.split("FINDING:").length - 1,
    `(S) an exact restatement, a denial or a claim's own words stay readable: ${JSON.stringify(body)}`,
  );
}

// (R) the re-ask answers for every stated line.
{
  const first = done(`${W}\n${AUTH}`);
  const e = proofReplyEvidence(first);
  assert(e.shaped === 2 && e.valid.length === 1, `(R) the line is evidence (${JSON.stringify(e)})`);
  const found = "FINDING: HIGH | c.sh | sh c.sh | auth is bypassed";
  const refused: [string, string][] = [
    ["dropped", W],
    ["downgraded", `${W}\n${found.replace("HIGH", "MEDIUM")}`],
    ["merged into the first finding's check", W.replace("LOW", "HIGH")],
    ["moved onto the first finding's check", `${W}\n${found.split("c.sh").join("b.sh")}`],
  ];
  for (const [tag, answer] of refused) {
    const r = await reasked(first, done(answer));
    assert(!r.ok && /stated/.test(r.why), `(R) ${tag}: refused (${JSON.stringify(r)})`);
  }
  const kept = await reasked(first, done(`${found}\n${W}`));
  assert(kept.ok && kept.findings.length === 2, `(R) answered: both run (${JSON.stringify(kept)})`);
  // Two stated lines are not both covered by one finding.
  const two = await reasked(done(`${AUTH}\nHIGH: the token is logged\n${V}`), done(V));
  assert(!two.ok && /for 2 finding/.test(two.why), `(R) one for two: ${JSON.stringify(two)}`);
  // Prose that restates a finding in other words is covered by that finding.
  const same = await reasked(done(`1. HIGH - x goes missing\n\n${V}`), done(V));
  assert(
    same.ok && same.findings.length === 1,
    `(R) a loose restatement (${JSON.stringify(same)})`,
  );
}
{
  const s = seam({ ok: true, text: done(FINDING), usage: USAGE, ms: 9 });
  const first = done(`${FINDING}\nHIGH: auth is bypassed, no check written`);
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, first, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants(assert, "R disclosed", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    s.asks.length === 1 && /; SKIPPED: HIGH: auth is bypassed, no check written/.test(reason),
    `(R) the line the re-ask stood over is on the reason (${reason})`,
  );
}

// (M) the shapes the review listed.
for (const line of [
  "Sev-1: auth is bypassed",
  "SEV 2 - auth is bypassed",
  "Major defect: auth is bypassed",
  "- **Severe bug 2:** auth is bypassed",
  "Regression 1: add() subtracts",
  "I found one high severity defect in login.ts",
  "I found 2 critical bugs.",
  "One finding, which I could not turn into a check: auth is bypassed",
  "Two findings that cannot be proven: x and y",
]) {
  for (const body of [line, `${W}\n${line}`]) {
    const r = parseProofReply(done(body));
    assert(!r.ok, `(M) a stated finding is never dropped: ${JSON.stringify(body)}`);
  }
}
for (const line of [
  "Major defects were not found.",
  "Major version bump: none needed.",
  "Severe weather is out of scope.",
  "Regression: the suite passes at the head.",
  "Regression tests: 40 passed.",
  "I found no high severity defect.",
  "I found the high-level design sound.",
  "Two findings, both red at the head:",
  "One finding is below.",
]) {
  const r = parseProofReply(done(`${line}\n${V}`));
  assert(r.ok, `(M) ordinary prose stays readable: ${line} (${JSON.stringify(r)})`);
}

// (T) truthful no-finding replies.
const truthful = [
  "Findings: none",
  "**Findings:** None.",
  "## Findings: none found",
  "**Findings**\n\nNone.",
  "Findings:\nNo defects found.",
  "Low: nothing to report.",
  "HIGH: no defects found",
  "CRITICAL: none, HIGH: none; LOW: 0",
  "Issue #7 (high priority) is delivered correctly.",
  "I checked the high-priority paths (HIGH severity) and found nothing.",
  "I reviewed the diff (HIGH severity first) and found no defects.",
];
for (const body of truthful) {
  const r = parseProofReply(done(body));
  assert(r.ok && r.findings.length === 0, `(T) readable: ${body} (${JSON.stringify(r)})`);
  assert(proofReplyEvidence(body).shaped === 0, `(T) and no evidence: ${body}`);
  const again = await reasked(body, "REVIEW: DONE");
  assert(again.ok && again.findings.length === 0, `(T) the re-ask completes: ${body}`);
}
{
  const r = parseProofReply(done("Findings: none"));
  assert(
    r.ok && r.normalised?.skipped.join() === "Findings: none",
    `(T) the skipped denial is disclosed (${JSON.stringify(r)})`,
  );
}
// A negation covers the whole line, or it is none.
for (const body of [
  "Findings: none of the inputs is validated",
  "Findings: none, but auth is bypassed",
  "**Findings**\nNone of the inputs is validated.",
  "**Findings**\n- auth is bypassed",
  "**Findings**",
  "Findings (one): the cache leaks:\nNone.",
  `Findings: none\n${V}`,
  `Findings\nNone.\n${V}`,
  "Findings: none\nFinding 1: auth is bypassed",
  "Findings: none\nHIGH: auth is bypassed",
  "Low: nothing to report validates the token.",
  "HIGH: nothing checks the token",
  "HIGH: no defects found by the validator are reported",
  "CRITICAL: none, HIGH: auth is bypassed",
  "Issue #7 (high priority): auth is bypassed",
  "Issue 2 (high priority) the parser drops x",
  "Issue #7 (high priority) is delivered correctly, but auth is bypassed.",
  "Defect 1 (high): auth is bypassed",
  "I checked login (HIGH severity) and found nothing that validates the token.",
  "I checked login, auth is bypassed (HIGH), and found nothing.",
  "I checked login which is bypassed (HIGH) and found nothing.",
  "I checked login (HIGH severity) and found nothing. But auth is bypassed.",
]) {
  const r = parseProofReply(done(body));
  assert(!r.ok, `(T) a partial negation is not one: ${JSON.stringify(body)}`);
}

// (L) the new patterns read a long line in linear time too.
for (const line of [
  `I found ${"1 ".repeat(50_000)}`,
  `I checked ${"a ".repeat(50_000)}and found`,
  `One finding${" could not".repeat(10_000)}`,
  `HIGH: ${"none, HIGH: ".repeat(8_000)}x`,
  `HIGH: the parser${" ".repeat(100_000)}x`,
]) {
  const t0 = performance.now();
  parseProofReply(done(`${line}\n${V}`));
  const ms = performance.now() - t0;
  assert(ms < 2_000, `(L) ${line.slice(0, 12)}: ${ms.toFixed(0)} ms`);
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-stated");

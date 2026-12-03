/**
 * smoke-tests/test-lean-direct-proof-review-normalise — formatting alone must not lose a proof
 * review, and a finding the grammar cannot read must never read as a clean one.
 *
 *  - (Z) a zero-finding reply that states a severity-led or "Defect N (SEVERITY)" line is unreadable,
 *    and the re-ask's evidence counts those lines, so "no findings" cannot answer them;
 *  - (N) a whole-line bold, a known severity in another case and one bare `Findings` heading are read;
 *  - (U) everything else stays unreadable;
 *  - (D) the review discloses what was normalised and the heading it skipped, on every path that
 *    reads a reply: the first one, the re-ask's answer and the path re-ask's answer.
 */
import { parseProofReply, proofReplyEvidence } from "../src/lean-direct-proof-review-checks.ts";
import { reaskProofReply } from "../src/lean-direct-proof-review-reask.ts";
import { REGRESSION_CHECK, direct, invariants, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import {
  CHECK,
  FINDING,
  HEADED,
  USAGE,
  seam,
  withSession,
} from "./lib/lean-direct-proof-reask-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const V = "FINDING: HIGH | a.sh | sh a.sh | the parser drops x";
const W = "FINDING: LOW | b.sh | sh b.sh | the cache is never cleared";
const done = (body: string): string => `${body}\nREVIEW: DONE`;
const bold = (line: string): string => `**${line}**`;

// (Z) no finding the grammar reads, but a line that states one.
for (const line of [
  "HIGH | a.sh | sh a.sh | x",
  "Issues:\n- CRITICAL: data loss",
  "1. **HIGH** - the parser drops x",
  "2) [Medium] the parser drops x",
  "_LOW_: the parser drops x",
  "| 1 | HIGH | the parser drops x |",
  "### High: the parser drops x",
  "**Severity:** HIGH",
  "High-severity defect: the parser drops x",
  "Defect 1 (CRITICAL): the parser drops x",
  "**Issue #2 (high)** the parser drops x",
  "- Bug 3 [MEDIUM]: the parser drops x",
  "Bug: HIGH, the parser drops x",
  "Defect A: the parser drops x (HIGH)",
  "- the parser drops x (HIGH)",
  "- the parser drops x; severity: high",
]) {
  const r = parseProofReply(done(line));
  assert(!r.ok, `(Z) a stated finding is never clean: ${JSON.stringify(line)}`);
  const e = proofReplyEvidence(done(line));
  assert(e.shaped === 1 && e.valid.length === 0, `(Z) the evidence counts it: ${line}`);
}
for (const text of [
  "REVIEW: DONE",
  done(
    "I read the change.\n\n- the parser keeps x\n- the cache is cleared\n\nNo defect I can prove.",
  ),
  done("The issue asks for a highlight; nothing here allows a lower bound."),
]) {
  const r = parseProofReply(text);
  assert(r.ok && r.findings.length === 0, `(Z) a clean reply stays clean: ${JSON.stringify(text)}`);
  assert(proofReplyEvidence(text).shaped === 0, "(Z) and leaves no evidence");
}
// The re-ask cannot answer "no findings" over such a line, done line or not.
for (const text of [done("HIGH | a.sh | sh a.sh | x"), "Defect 1 (CRITICAL): data loss"]) {
  const r = await reaskProofReply(
    { continueSession: async () => ({ ok: true, text: "REVIEW: DONE", usage: USAGE, ms: 1 }) },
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
  assert(!r.ok && /no finding over a first reply/.test(r.why), `(Z) refused: ${text}`);
}

// (N) what is read, what is said of it, and the same lines in the evidence.
const lower = V.replace("HIGH", "high");
const read: [string, string, number, string[], string[]][] = [
  ["bold line", bold(V), 1, ["bold"], []],
  ["lower case", lower, 1, ["case"], []],
  ["bold and case", `${bold(lower)}\n${W}`, 2, ["bold", "case"], []],
  ["bare heading", `Findings\n${V}`, 1, ["heading"], ["Findings"]],
  ["colon heading", `Findings:\n\n${V}`, 1, ["heading"], ["Findings:"]],
  ["bold heading", `${bold("Findings")}\n\n${V}`, 1, ["heading"], [bold("Findings")]],
  [
    "parenthesis",
    `Findings (red at base too):\n${V}`,
    1,
    ["heading"],
    ["Findings (red at base too):"],
  ],
  ["comma", `Findings, worst first:\n${V}`, 1, ["heading"], ["Findings, worst first:"]],
  [
    "a list restating every finding",
    `Findings:\n1. **HIGH - x is dropped**\ndetail\n\n2. LOW - the cache\n\nBoth ran red.\n\n${V}\n${W}`,
    2,
    ["heading"],
    ["Findings:"],
  ],
];
for (const [tag, body, n, kinds, skipped] of read) {
  const r = parseProofReply(done(body));
  assert(r.ok && r.findings.length === n, `(N) ${tag} is read (${JSON.stringify(r)})`);
  if (!r.ok) continue;
  assert(r.findings[0]?.severity === "HIGH", `(N) ${tag}: the severity is the known one`);
  assert(r.findings[0]?.claim === "the parser drops x", `(N) ${tag}: the claim is as written`);
  assert(
    JSON.stringify([r.normalised?.kinds, r.normalised?.skipped]) ===
      JSON.stringify([kinds, skipped]),
    `(N) ${tag}: what was normalised is named (${JSON.stringify(r.normalised)})`,
  );
  const e = proofReplyEvidence(done(body));
  assert(e.valid.length === n && e.shaped === n, `(N) ${tag}: the evidence reads the same lines`);
}
{
  // A reply the strict grammar reads is untouched, even when its prose repeats severities.
  const r = parseProofReply(done(`- HIGH: x\n- HIGH: x again\n- LOW: y\n${V}`));
  assert(
    r.ok && r.findings.length === 1 && r.normalised === undefined,
    `(N) the prose guard applies only to a skipped heading (${JSON.stringify(r)})`,
  );
}

// (U) ambiguous stays unreadable.
const unread: [string, string][] = [
  ["bold singular", bold("Finding 1: parser drops X")],
  ["singular", "Finding 1: X:"],
  ["bold singular beside a finding", `${bold("Finding 1: parser drops X")}\n${V}`],
  ["singular beside a finding", `Finding 1: X:\n${V}`],
  ["a bare singular", `Finding:\n${V}`],
  ["none", "Findings: none"],
  ["none beside a finding", `Findings: none\n${V}`],
  ["a heading alone", "Findings:"],
  ["a bold heading alone", bold("Findings")],
  ["a heading over prose", "Findings:\n- the parser drops x"],
  ["text after the colon", `Findings: the cache is never cleared:\n${V}`],
  ["text after the parenthesis", `Findings (one): the cache is never cleared:\n${V}`],
  ["text after the comma's colon", `Findings, one: the cache is never cleared:\n${V}`],
  ["a parenthesis that is a sentence", `Findings (a) are that the cache leaks\n${V}`],
  ["a severity in the heading", `Findings (one HIGH unproven):\n${V}`],
  ["a pipe in the heading", `Findings (a | b):\n${V}`],
  ["a numbered heading", `1. Findings:\n${V}`],
  ["a dash heading", `Findings - the cache leaks:\n${V}`],
  ["half-bold heading", `${bold("Findings")} the cache leaks:\n${V}`],
  ["two headings", `Findings:\n${V}\nFindings (more):\n${W}`],
  ["a heading after the findings", `${V}\nFindings:\n- the cache leaks`],
  ["more items than findings", `Findings:\n- the parser drops x\n- the cache leaks\n${V}`],
  ["an item after the findings", `Findings:\n- the parser drops x\n${V}\n- the cache leaks`],
  ["more paragraphs than findings", `Findings:\n\nx is dropped.\n\nThe cache leaks.\n\n${V}`],
  ["more severities than findings", `HIGH: x\nLOW: the cache\n\nFindings:\n${V}`],
  ["more defects than findings", `Defect 1 (HIGH): x\nDefect 2 (LOW): y\n\nFindings:\n${V}`],
  ["unknown severity", V.replace("HIGH", "severe")],
  ["bold unknown severity", bold(V.replace("HIGH", "Blocker"))],
  ["half-bold", V.replace("FINDING:", "**FINDING:**")],
  ["inner bold", bold(V.replace("the parser", "**the parser**"))],
  ["triple emphasis", `*${bold(V)}*`],
  ["bold bullet", `- ${bold(V)}`],
  ["bullet", `- ${V}`],
  ["keyword case", V.replace("FINDING", "Finding")],
  ["a bold trailing pipe", bold(`${V} |`)],
];
for (const [tag, body] of unread)
  assert(!parseProofReply(done(body)).ok, `(U) ${tag} stays unreadable: ${JSON.stringify(body)}`);
for (const text of [V, `${V}\n**REVIEW: DONE**`, `${V}\nReview: done`])
  assert(!parseProofReply(text).ok, `(U) the done line stays strict: ${JSON.stringify(text)}`);

// (D1) the c55 heading is read without a re-ask, and the reason says what was skipped.
{
  const s = seam({ ok: true, text: done(FINDING), usage: USAGE, ms: 9 });
  const c55 = HEADED.replace(/^Findings.*$/m, "Findings (all red at base too - gaps in the fix):");
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, c55, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants(assert, "D1 heading", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    s.asks.length === 0 && r.outcome?.kind === "done" && /findings=1 proven=1/.test(reason),
    `(D1) the heading costs no re-ask (${String(s.asks.length)}: ${reason})`,
  );
  assert(
    / normalised=heading\b/.test(reason) &&
      /; SKIPPED: Findings \(all red at base too - gaps in the fix\):; DISCLOSED: /.test(reason),
    `(D1) what was normalised and the skipped text are on the reason (${reason})`,
  );
}
// (D2) a strictly read reply adds nothing to the reason.
{
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, done(FINDING), withSession));
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && !/normalised=|SKIPPED/.test(reason),
    `(D2) no token on a strict reply (${reason})`,
  );
}
// (D3) the re-ask's answer, and first-reply evidence that was normalised, are disclosed too.
{
  const s = seam({ ok: true, text: done(`Findings:\n${FINDING}`), usage: USAGE, ms: 9 });
  const first = done(`Finding summary:\n${bold(FINDING)}`);
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, first, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants(assert, "D3 re-ask", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    s.asks.length === 1 &&
      r.outcome?.kind === "done" &&
      / normalised=bold,heading\b/.test(reason) &&
      /; SKIPPED: Findings:; DISCLOSED/.test(reason),
    `(D3) the re-ask's normalising is disclosed (${reason})`,
  );
}
// (D4) so is the path re-ask's answer, read by the same parser.
{
  const refused = FINDING.split(CHECK).join("gone.sh");
  const answer = done(`Findings:\n${bold(FINDING.replace("HIGH", "high"))}`);
  const s = seam({ ok: true, text: answer, usage: USAGE, ms: 9 });
  const r = await direct(
    reviewer({ [CHECK]: REGRESSION_CHECK }, done(refused), withSession),
    undefined,
    { continueSession: s.fn },
  );
  invariants(assert, "D4 path re-ask", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    /reaskPaths=1 repathed=1/.test(reason) &&
      / normalised=bold,case,heading\b/.test(reason) &&
      /; SKIPPED: Findings:; DISCLOSED/.test(reason),
    `(D4) the path re-ask's normalising is disclosed (${reason})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-normalise");

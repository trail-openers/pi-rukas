/**
 * smoke-tests/test-lean-direct-proof-denial — #2910: the none sentinel wearing prose is no finding.
 *
 * In a field run the proof reviewer answered `FINDING: none - no defect provable red at head and green
 * at base`. The strict grammar read no such line, so the reply became an unreadable finding line, the
 * re-ask's honest `none` lost to that line's finding-shape, and the review died `review incomplete`.
 *
 * The exemption is one whole-value predicate over the value after the finding keyword, consulted by BOTH
 * readers of a reply, so parser and evidence counter agree. It fails closed: the key is the WHOLE value,
 * never the word `none` inside it, a heading (`Findings:`) is never a denial, and the prose after the
 * sentinel is a denial only while EVERY one of its words is on the closed allow-list of review-meta words
 * in `lean-direct-proof-denial-words.ts` — `FINDING: none - sql injection` is held, not read as denial.
 */
import { isDenialLine } from "../src/lean-direct-proof-denial.ts";
import { parseProofReply, proofReplyEvidence } from "../src/lean-direct-proof-review-checks.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const done = (body: string): string => `${body}\nREVIEW: DONE`;
const FIELD = "FINDING: none - no defect provable red at head and green at base";

// (S1) the sentinel with the reviewer's own commentary after it reads as no finding, in both readers.
const denials = [
  FIELD,
  "FINDING: none — no defect provable",
  "FINDING: none – nothing provable",
  "FINDING: none ‒ nothing",
  "FINDING: none ― nothing",
  "FINDING: none － nothing",
  "FINDING: none → nothing",
  "FINDING: none, nothing to report",
  "FINDING: none (nothing to report)",
  "**FINDING:** none",
  "FINDING: **none**",
  "`FINDING: none`",
  "FINDING:  none",
  "FINDING : none",
  "FINDING: none |",
  "FINDING: NONE",
  "- FINDING: none",
  "1. FINDING: none",
  "Findings: none - nothing provable",
  "FINDING: none found",
  "FINDING: 0",
  "FINDING: n/a",
  "FINDING: nothing to report",
];
for (const line of denials) {
  assert(isDenialLine(line), `(S1) ${JSON.stringify(line)} is a denial`);
  const reply = done(line);
  const r = parseProofReply(reply);
  assert(
    r.ok && r.findings.length === 0,
    `(S1) it parses to no finding: ${JSON.stringify(line)} (${JSON.stringify(r)})`,
  );
  assert(
    proofReplyEvidence(reply).shaped === 0,
    `(S1) and the evidence agrees: ${JSON.stringify(line)}`,
  );
}

// (S2) the key is the whole value: one word that asserts behaviour and the line stays a finding.
const kept = [
  "FINDING: none of the inputs is validated",
  "FINDING: none, but auth is bypassed",
  "FINDING: none - the parser drops x",
  "FINDING: none. The parser drops x",
  "FINDING: none - auth is bypassed",
  "FINDING: none - no defects found by the validator are reported",
  "FINDING: none - sql injection",
  "FINDING: none - token check skipped",
  "FINDING: none - exec",
  "FINDING: none - rce",
  "FINDING: none - sql injection found",
  "FINDING: none - the parser skipped the check",
  "FINDING: none - not validated",
  "FINDING: none - input unchecked",
  "FINDING: none - no defect, the suite hangs",
];
for (const line of kept) {
  assert(!isDenialLine(line), `(S2) ${JSON.stringify(line)} is not a denial`);
  const reply = done(line);
  const r = parseProofReply(reply);
  assert(!r.ok, `(S2) and it stays unreadable: ${JSON.stringify(line)} (${JSON.stringify(r)})`);
  assert(
    proofReplyEvidence(reply).shaped >= 1,
    `(S2) and the evidence counts it: ${JSON.stringify(line)}`,
  );
}

// (S3) a grammar-valid finding whose fields merely contain `none` is still one finding, still shaped.
for (const line of [
  "FINDING: HIGH | a.sh | sh a.sh | none of the inputs is validated",
  "FINDING: HIGH | none | sh none | none",
  "FINDING: LOW | n/a | sh n/a | n/a",
]) {
  assert(!isDenialLine(line), `(S3) a grammar row is never a denial: ${JSON.stringify(line)}`);
  const r = parseProofReply(done(line));
  assert(
    r.ok && r.findings.length === 1,
    `(S3) it is still one finding: ${JSON.stringify(line)} (${JSON.stringify(r)})`,
  );
  assert(
    proofReplyEvidence(done(line)).shaped === 1,
    `(S3) and still finding-shaped: ${JSON.stringify(line)}`,
  );
}

// (S4) a sentinel beside a finding never launders it. A second line shaped like a finding holds the
// sentinel to its own shape, so the reply stays unreadable whether that line is off the grammar
// (`FINDING: SEVERE | …`) or in it — a `none` line can never stand in for a finding the reviewer wrote.
{
  const besideUnreadable = parseProofReply(done(`${FIELD}\nFINDING: SEVERE | x | y | z`));
  assert(
    !besideUnreadable.ok,
    `(S4) a sentinel beside another unreadable line keeps the reply unreadable (${JSON.stringify(besideUnreadable)})`,
  );
  const besideShaped = proofReplyEvidence(done(`${FIELD}\nFINDING: SEVERE | x | y | z`));
  assert(
    besideShaped.shaped === 2,
    `(S4) beside an unreadable line the sentinel counts as shaped (${besideShaped.shaped})`,
  );
  const besideGrammar = parseProofReply(
    done(`${FIELD}\nFINDING: HIGH | a.sh | sh a.sh | the parser drops x`),
  );
  assert(
    !besideGrammar.ok,
    `(S4) a sentinel beside a grammar finding keeps the reply unreadable (${JSON.stringify(besideGrammar)})`,
  );
  const besideStated = parseProofReply(done(`${FIELD}\nHIGH: auth is bypassed`));
  assert(
    !besideStated.ok,
    `(S4) a sentinel beside a stated finding keeps the reply unreadable (${JSON.stringify(besideStated)})`,
  );
}

// (S5) a finding keyword that carries no value of its own is a heading, never a denial.
for (const line of ["Findings:", "Findings", "**Findings**", "### Findings"]) {
  assert(!isDenialLine(line), `(S5) ${JSON.stringify(line)} is a heading, not a denial`);
}

// (S6) the pattern is linear: a line over 100 000 characters is read in milliseconds, not seconds.
{
  const long = `FINDING: none ${"- no defect provable".repeat(5000)}`;
  assert(long.length > 100_000, `(S6) the row is over 100 000 characters (${long.length})`);
  const started = Date.now();
  const denied = isDenialLine(long);
  const ms = Date.now() - started;
  assert(denied && ms < 1000, `(S6) a 100 000-character line is read in ${ms} ms`);
}

if (failures.length > 0) process.exit(1);
console.log("All lean-direct-proof-denial checks passed.");

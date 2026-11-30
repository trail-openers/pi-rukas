/**
 * smoke-tests/test-lean-direct-proof-review-checks — the driver, not the model, decides what a
 * proof reviewer's finding proves.
 *
 * Acceptance check 1 of the direct proof review (`PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW`): the
 * driver runs each finding's check itself, three times, with a timeout. A finding is PROVEN only
 * when all three runs fail on an assertion. A green check, a collection/import error, a timeout,
 * and a check red on only one of three runs are each unproven. The reply parser is pinned here
 * too: a reply the driver cannot read is never a clean one.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ProofFinding,
  parseProofReply,
  proveFinding,
} from "../src/lean-direct-proof-review-checks.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const scratch = mkdtempSync(path.join(tmpdir(), "lean-proof-checks-"));

/** A check file in the scratch tree and the finding that names it. */
function finding(name: string, body: string): ProofFinding {
  writeFileSync(path.join(scratch, name), body);
  return { severity: "CRITICAL", check: name, command: `sh ${name}`, claim: name };
}

const red = finding("red.sh", 'echo "AssertionError: add() subtracts"; exit 1\n');
const green = finding("green.sh", "exit 0\n");
const importError = finding(
  "import.sh",
  "echo \"ModuleNotFoundError: No module named 'feature'\"; echo AssertionError; exit 2\n",
);
const slow = finding("slow.sh", 'sleep 5; echo "AssertionError: late"; exit 1\n');
const flaky = finding(
  "flaky.sh",
  'n=$(cat flaky.n 2>/dev/null || echo 0); echo $((n + 1)) > flaky.n\nif [ "$n" = 0 ]; then echo "AssertionError: once"; exit 1; fi\nexit 0\n',
);
const noAssertion = finding("bare.sh", 'echo "something went wrong"; exit 1\n');

// (A1) red at head on all three runs, failing on an assertion: proven.
{
  const v = await proveFinding(scratch, red, { timeoutMs: 10_000 });
  assert(v.proven, `(A1) a check red on 3 of 3 runs with an assertion is proven (${v.why})`);
}
// (A2) a green check: unproven.
{
  const v = await proveFinding(scratch, green, { timeoutMs: 10_000 });
  assert(!v.proven && /passed/.test(v.why), `(A2) a green check is unproven (${v.why})`);
}
// (A3) a collection/import error, even beside assertion text: unproven.
{
  const v = await proveFinding(scratch, importError, { timeoutMs: 10_000 });
  assert(
    !v.proven && /collection|import/.test(v.why),
    `(A3) an import error is unproven (${v.why})`,
  );
}
// (A4) a timeout: unproven, and the run is cut at the timeout, not at the script's own end.
{
  const t0 = Date.now();
  const v = await proveFinding(scratch, slow, { timeoutMs: 300 });
  assert(!v.proven && /timed out/.test(v.why), `(A4) a timed-out check is unproven (${v.why})`);
  assert(Date.now() - t0 < 4_000, "(A4) the timeout cuts the run");
}
// (A5) red on only 1 of 3 runs: unproven.
{
  const v = await proveFinding(scratch, flaky, { timeoutMs: 10_000 });
  assert(!v.proven && /run 2/.test(v.why), `(A5) a check red once in three is unproven (${v.why})`);
}
// (A6) a red with no assertion failure in its output: unproven (when unsure, unproven).
{
  const v = await proveFinding(scratch, noAssertion, { timeoutMs: 10_000 });
  assert(!v.proven && /assertion/.test(v.why), `(A6) a bare non-zero exit is unproven (${v.why})`);
}
// (A7) a check path that escapes the scratch tree or does not exist: unproven, never run.
{
  const out = await proveFinding(scratch, { ...red, check: "../outside.sh" }, { timeoutMs: 1_000 });
  assert(!out.proven, `(A7) an escaping check path is unproven (${out.why})`);
  const gone = await proveFinding(scratch, { ...red, check: "missing.sh" }, { timeoutMs: 1_000 });
  assert(!gone.proven, `(A7) a missing check file is unproven (${gone.why})`);
}

// (P) the reply parser.
{
  const ok = parseProofReply(
    "thinking...\nFINDING: HIGH | tests/x.test.sh | sh tests/x.test.sh | a | b | add subtracts\nREVIEW: DONE\n",
  );
  assert(
    ok.ok &&
      ok.findings.length === 1 &&
      ok.findings[0]?.severity === "HIGH" &&
      ok.findings[0]?.command === "sh tests/x.test.sh | a | b" &&
      ok.findings[0]?.claim === "add subtracts",
    `(P1) a finding line parses; a piped command keeps its pipes (${JSON.stringify(ok)})`,
  );
  const clean = parseProofReply("REVIEW: DONE");
  assert(clean.ok && clean.findings.length === 0, "(P2) no findings and REVIEW: DONE is clean");
  const prose = parseProofReply("Looks fine to me.");
  assert(!prose.ok && prose.why !== "", "(P3) a reply with no REVIEW: DONE is unreadable");
  const bad = parseProofReply("FINDING: SEVERE | x | y | z\nREVIEW: DONE");
  assert(!bad.ok, "(P4) a malformed finding line makes the reply unreadable");
  const short = parseProofReply("FINDING: LOW | x | y\nREVIEW: DONE");
  assert(!short.ok, "(P5) a finding line missing a field makes the reply unreadable");
}

rmSync(scratch, { recursive: true, force: true });
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-checks");

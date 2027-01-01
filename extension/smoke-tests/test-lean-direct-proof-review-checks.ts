/**
 * smoke-tests/test-lean-direct-proof-review-checks — the driver, not the model, decides what a
 * proof reviewer's finding proves.
 *
 * Acceptance check 1 of the direct proof review: the
 * driver runs each finding's check itself, three times, with a timeout. A finding is PROVEN only
 * when all three runs fail on an assertion. A green check, a collection/import error, a timeout,
 * and a check red on only one of three runs are each unproven. The reply parser is pinned here
 * too: a reply the driver cannot read is never a clean one.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ProofFinding,
  parseProofReply,
  proveFinding,
} from "../src/lean-direct-proof-review-checks.ts";
import type { ProofRunRecord } from "../src/lean-direct-proof-record.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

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
const slow = finding("slow.sh", 'sleep 60; echo "AssertionError: late"; exit 1\n');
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
  assert(Date.now() - t0 < 50_000, "(A4) the timeout cuts the run");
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

// (A8) an explicit check environment keeps its own PYTHONPATH behind the tree entries.
{
  const root = path.join(scratch, "python-env");
  mkdirSync(root);
  writeFileSync(path.join(root, "setup.py"), "");
  writeFileSync(path.join(root, "check.py"), "");
  const finding: ProofFinding = {
    severity: "CRITICAL",
    check: "check.py",
    command: "python3 -c 'import os; print(os.environ[\"PYTHONPATH\"]); assert False' # check.py",
    claim: "the check sees the caller's path",
  };
  const runs: ProofRunRecord[] = [];
  await withEnv({ PYTHONPATH: "process-value" }, async () => {
    const verdict = await proveFinding(root, finding, {
      env: { ...process.env, PYTHONPATH: "caller-value" },
      runs,
    });
    assert(verdict.proven, `(A8) the intentional assertion is red (${verdict.why})`);
  });
  assert(
    runs.length === 3 && runs.every((run) => run.tail.includes(`${root}:caller-value`)),
    `(A8) the explicit caller PYTHONPATH is preserved (${runs.map((run) => run.tail).join(" | ")})`,
  );
}

// (P) the reply parser: strict, so a finding the grammar cannot read is never a clean reply.
{
  const ok = parseProofReply(
    "thinking...\nFINDING: HIGH | tests/x.test.sh | sh tests/x.test.sh | returns a | b\nREVIEW: DONE\n",
  );
  assert(
    ok.ok &&
      ok.findings.length === 1 &&
      ok.findings[0]?.severity === "HIGH" &&
      ok.findings[0]?.command === "sh tests/x.test.sh" &&
      ok.findings[0]?.claim === "returns a | b",
    `(P1) a finding line parses; a pipe in the claim stays in the claim (${JSON.stringify(ok)})`,
  );
  const clean = parseProofReply("REVIEW: DONE");
  assert(clean.ok && clean.findings.length === 0, "(P2) no findings and REVIEW: DONE is clean");
  const prose = parseProofReply("Looks fine to me.");
  assert(!prose.ok && prose.why !== "", "(P3) a reply with no REVIEW: DONE is unreadable");
  const unread: [string, string][] = [
    ["P4 bad severity", "FINDING: SEVERE | x | y | z"],
    ["P5 missing field", "FINDING: LOW | x | y"],
    ["P6 bullet", "- FINDING: CRITICAL | a.sh | sh a.sh | broken"],
    ["P7 bold", "**FINDING:** CRITICAL | a.sh | sh a.sh | broken"],
    ["P8 backticks", "`FINDING: CRITICAL | a.sh | sh a.sh | broken`"],
    ["P9 case", "Finding: CRITICAL | a.sh | sh a.sh | broken"],
    ["P11 trailing pipe", "FINDING: HIGH | a.sh | sh a.sh | broken |"],
    ["P12 empty field", "FINDING: HIGH || a.sh | sh a.sh | broken"],
  ];
  for (const [tag, line] of unread) {
    const r = parseProofReply(`${line}\nREVIEW: DONE`);
    assert(!r.ok, `(${tag}) a finding-like line off the grammar is unreadable: ${line}`);
  }
  const lower = parseProofReply("FINDING: critical | a.sh | sh a.sh | broken\nREVIEW: DONE");
  assert(
    lower.ok && lower.findings.length === 1 && lower.findings[0]?.severity === "CRITICAL",
    `(P10) a known severity in another case is read (${JSON.stringify(lower)})`,
  );
  const looksLike: [string, string][] = [
    ["P14 numbered", "FINDING 1: CRITICAL | a.sh | sh a.sh | broken"],
    ["P15 hash-numbered", "Finding #1: CRITICAL | a.sh | sh a.sh | broken"],
    ["P16 plural", "FINDINGS: CRITICAL | a.sh | sh a.sh | broken"],
    ["P17 dash", "FINDING - CRITICAL | a.sh | sh a.sh | broken"],
    ["P18 no colon", "FINDING | CRITICAL | a.sh | sh a.sh | broken"],
    ["P19 bracket", "FINDING [CRITICAL]: a.sh | sh a.sh | broken"],
    ["P20 severity first", "CRITICAL FINDING | a.sh | sh a.sh | broken"],
    ["P21 list number", "1. FINDING: CRITICAL | a.sh | sh a.sh | broken"],
    ["P22 table row", "| FINDING | CRITICAL | a.sh | sh a.sh | broken |"],
  ];
  for (const [tag, line] of looksLike) {
    const r = parseProofReply(`${line}\nREVIEW: DONE`);
    assert(!r.ok, `(${tag}) a finding-shaped line off the grammar is unreadable: ${line}`);
  }
  for (const prose of ["My one finding: nothing is wrong.", "The finding: the code is fine."]) {
    const r = parseProofReply(`${prose}\nREVIEW: DONE`);
    assert(
      r.ok && r.findings.length === 0,
      `(P23) prose that mentions a finding mid-sentence stays readable: ${prose}`,
    );
  }
  const early = parseProofReply("REVIEW: DONE\nFINDING: CRITICAL | a.sh | sh a.sh | broken\n");
  assert(!early.ok, "(P13) REVIEW: DONE must be the last non-empty line");
}

rmSync(scratch, { recursive: true, force: true });
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-checks");

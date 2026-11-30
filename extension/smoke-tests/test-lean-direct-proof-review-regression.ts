/**
 * smoke-tests/test-lean-direct-proof-review-regression — a proof is a REGRESSION: red at the head
 * and green at the base.
 *
 * Red three times at the head proves only that the check fails there: a check that always fails, or
 * one encoding the reviewer's own misreading, is red at the head too. So a finding red at the head is
 * run once more at the run's base commit. Green there is a proven regression and a CRITICAL one blocks;
 * red there too is disclosed (`redAtBase`) and never blocks. A command that does not run the named
 * check proves nothing.
 */
import { REGRESSION_CHECK, direct, invariants, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

// (R1) a check that fails everywhere is red at the base too: disclosed, never a block.
{
  const r = await direct(
    reviewer(
      { "proof-checks/always.sh": 'echo "AssertionError: nope"; exit 1\n' },
      "FINDING: CRITICAL | proof-checks/always.sh | sh proof-checks/always.sh | broken\nREVIEW: DONE",
    ),
    undefined,
  );
  invariants(assert, "R1 always red", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /proven=1 provenRegression=0 redAtBase=1 provenCritical=0/.test(reason) &&
      /CRITICAL red at base too/.test(reason),
    `(R1) an always-red CRITICAL is red at base, disclosed, not a block (${r.outcome?.kind}: ${reason})`,
  );
}

// (R2) a real regression — green at the base, red at the head — is proven and a CRITICAL blocks.
{
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed\nREVIEW: DONE",
    ),
    undefined,
  );
  invariants(assert, "R2 regression", r);
  assert(
    r.outcome?.kind === "error" &&
      /proven CRITICAL regression: a changed/.test(r.outcome?.message ?? "") &&
      /provenRegression=1 redAtBase=0 provenCritical=1/.test(r.outcome?.reason ?? ""),
    `(R2) a proven CRITICAL regression blocks (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (R3) a command that does not name its check file proves nothing.
{
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/a.sh | grep -q 'a = 1' a.ts && exit 0; echo AssertionError; exit 1 | a changed\nREVIEW: DONE",
    ),
    undefined,
  );
  invariants(assert, "R3 unnamed check", r);
  assert(
    r.outcome?.kind === "done" && /does not run the named check/.test(r.outcome?.reason ?? ""),
    `(R3) a command that does not run the named check is unproven (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-regression");

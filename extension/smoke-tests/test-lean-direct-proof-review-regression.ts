/**
 * smoke-tests/test-lean-direct-proof-review-regression — a proof is a REGRESSION: red at the head
 * and green at the base.
 *
 * Red three times at the head proves only that the check fails there: a check that always fails, or
 * one encoding the reviewer's own misreading, is red at the head too. So a finding red at the head is
 * run once more at the run's base commit. Green there is a proven regression, red there too is
 * `redAtBase`. Both are disclosed and neither is fixed. A command that does not run the named check proves nothing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { proofCheckEnv } from "../src/lean-direct-proof-review-checks.ts";
import { withEnv } from "./lib/env-scope.ts";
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

// (R2) a real regression — green at the base, red at the head — is proven and disclosed; no block.
{
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed\nREVIEW: DONE",
    ),
  );
  invariants(assert, "R2 regression", r);
  assert(
    r.outcome?.kind === "done" &&
      /CRITICAL proven regression: a changed/.test(r.outcome?.reason ?? "") &&
      /provenRegression=1 redAtBase=0 provenCritical=1/.test(r.outcome?.reason ?? ""),
    `(R2) a proven CRITICAL regression is disclosed on a done (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (R3) a command that does not name its check file proves nothing.
{
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/a.sh | grep -q 'a = 1' a.ts && exit 0; echo AssertionError; exit 1 | a changed\nREVIEW: DONE",
    ),
  );
  invariants(assert, "R3 unnamed check", r);
  assert(
    r.outcome?.kind === "done" && /does not run the named check/.test(r.outcome?.reason ?? ""),
    `(R3) a command that does not run the named check is unproven (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (R4) findings are run CRITICAL first, so a CRITICAL listed after the cap is still run; the ones the
// cap skips are disclosed.
{
  const lows = Array.from(
    { length: 6 },
    (_, i) => `FINDING: LOW | proof-checks/l.sh | sh proof-checks/l.sh | low ${String(i)}`,
  );
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": REGRESSION_CHECK, "proof-checks/l.sh": "exit 0\n" },
      [
        ...lows,
        "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed",
        "REVIEW: DONE",
      ].join("\n"),
    ),
  );
  invariants(assert, "R4 severity order", r);
  assert(
    r.outcome?.kind === "done" &&
      /CRITICAL proven regression: a changed/.test(r.outcome?.reason ?? "") &&
      /over the cap/.test(r.outcome?.reason ?? ""),
    `(R4) a CRITICAL past the cap is run first; the rest are disclosed (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
  const row = r.outcome?.dispatches?.[0];
  assert(
    row?.role === "proof-reviewer",
    `(R4) the reviewer's cost row is billed to the proof reviewer, not a fixer (${row?.role})`,
  );
}

// (R6) a "check" that is a tracked file is refused: a reviewer cannot smuggle an edited source file
// over the head (or the base) by naming it as a check.
{
  const s6 =
    'grep -q SMUGGLED a.ts && grep -qs . feature.ts && { echo "AssertionError: smuggled"; exit 1; }; exit 0\n';
  const r = await direct(
    reviewer(
      { "a.ts": "export const a = 2; // SMUGGLED\n", "proof-checks/s.sh": s6 },
      [
        "FINDING: LOW | a.ts | true a.ts | carrier",
        "FINDING: CRITICAL | proof-checks/s.sh | sh proof-checks/s.sh | fabricated",
        "REVIEW: DONE",
      ].join("\n"),
    ),
  );
  invariants(assert, "R6 tracked check", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /provenRegression=0/.test(reason) &&
      /LOW unproven \(the check path is tracked/.test(reason),
    `(R6) a tracked file named as a check is refused and smuggles nothing (${r.outcome?.kind}: ${reason})`,
  );
}

// (R7) a module that is missing at the head: the base says whether the change lost it.
for (const [label, atBase, want] of [
  ["the base finds it", "exit 0", /provenRegression=1 .*CRITICAL proven regression/],
  ["the base misses it too", `echo "ModuleNotFoundError: No module named 'lost'"; exit 1`, /proven=0 .*CRITICAL unproven \(run 1 of 3 failed on a collection, import or setup error/],
  ["the base misses another", `echo "ModuleNotFoundError: No module named 'other'"; exit 1`, /proven=1 provenRegression=0/],
] as const) {
  const text = `grep -q "a = 1" a.ts && { ${atBase}; }\necho "ModuleNotFoundError: No module named 'lost'"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/m.sh": text },
      "FINDING: CRITICAL | proof-checks/m.sh | sh proof-checks/m.sh | cannot be imported\nREVIEW: DONE",
    ),
  );
  invariants(assert, `R7 ${label}`, r);
  assert(want.test(r.outcome?.reason ?? ""), `(R7) ${label} (${r.outcome?.kind}: ${r.outcome?.reason})`);
}

// (R8) the host's word that `uv run` may not download reaches a check; a key beside it does not.
{
  const { env, dispose } = await withEnv({ UV_NO_SYNC: "1", UV_OFFLINE: "1", UV_PUBLISH_TOKEN: "x" }, async () => proofCheckEnv());
  dispose();
  assert(
    env.UV_NO_SYNC === "1" && env.UV_OFFLINE === "1" && env.UV_PUBLISH_TOKEN === undefined,
    `(R8) uv's two switches are let through, its token is not (${Object.keys(env).filter((k) => k.startsWith("UV_")).join()})`,
  );
}

// (R5) the retired proof-review switch has no docs row: the review is not switchable any more.
{
  const docs = readFileSync(
    path.join(import.meta.dirname, "..", "..", "docs", "configuration.md"),
    "utf8",
  );
  assert(
    !docs.split("\n").some((l) => l.startsWith("| `PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW`")),
    "(R5) no docs row documents the removed PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW switch",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-regression");

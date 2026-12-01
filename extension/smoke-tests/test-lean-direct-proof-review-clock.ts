/**
 * smoke-tests/test-lean-direct-proof-review-clock — the proof checks run inside the step's clock.
 *
 * The clock is read before EVERY check run, not once per finding; a stop ends the remaining runs.
 * A stop is incomplete, and what was proven before it is still disclosed on the reason. Each
 * run is bounded by its own per-run timeout; there is no fixed total across runs (#2759 retired the
 * 15-minute cap, which S3 used to pin).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { proofClock, proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { REGRESSION_CHECK, direct, invariants, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-clock-"));

/** A clock that is live once `marker` exists: the cycle deadline is then inside the reserve. */
function clockAt(marker: string) {
  const deadline = 10 * 3_600_000;
  return (ctx: Parameters<NonNullable<Parameters<typeof direct>[4]>>[0]) => {
    ctx.run.deadlineMs = deadline;
    ctx.now = () => (existsSync(marker) ? deadline - 1 : 1);
  };
}

// (S1) the clock is read between the runs of one check: a stop after run 1 ends the step there.
{
  const marker = path.join(tmp, "s1");
  const count = path.join(tmp, "s1.count");
  const check = `echo x >> ${count}; touch ${marker}; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/s.sh": check },
      "FINDING: LOW | proof-checks/s.sh | sh proof-checks/s.sh | x\nREVIEW: DONE",
    ),
    undefined,
    {},
    () => {},
    clockAt(marker),
  );
  invariants(assert, "S1 stop between runs", r);
  const runs = readFileSync(count, "utf8").trim().split("\n").length;
  assert(runs === 1, `(S1) no run starts after the clock stops (${String(runs)} runs)`);
  assert(
    r.outcome?.kind === "error" && /^review incomplete/.test(r.outcome?.message ?? ""),
    `(S1) a stop mid-proof is incomplete (${r.outcome?.kind}: ${r.outcome?.message})`,
  );
}

// (S2) a stop after a proven CRITICAL regression is incomplete and still discloses the regression.
{
  const marker = path.join(tmp, "s2");
  const regress = REGRESSION_CHECK.replace(
    'grep -q "a = 1" a.ts ||',
    `grep -q "a = 1" a.ts && { touch ${marker}; exit 0; };`,
  );
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": regress, "proof-checks/l.sh": 'echo "AssertionError: l"; exit 1\n' },
      [
        "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed",
        "FINDING: LOW | proof-checks/l.sh | sh proof-checks/l.sh | low",
        "REVIEW: DONE",
      ].join("\n"),
    ),
    undefined,
    {},
    () => {},
    clockAt(marker),
  );
  invariants(assert, "S2 regression then stop", r);
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete/.test(r.outcome?.message ?? "") &&
      /provenCritical=1/.test(r.outcome?.reason ?? "") &&
      /CRITICAL proven regression: a changed/.test(r.outcome?.reason ?? ""),
    `(S2) the stop is incomplete and the proven regression is disclosed (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
}

// (S3) a hung check run is ended by its own per-run timeout (the cap S3 pinned was retired, #2759).
{
  const root = mkdtempSync(path.join(tmpdir(), "lean-proof-cap-"));
  writeFileSync(path.join(root, "slow.sh"), 'sleep 3; echo "AssertionError: late"; exit 1\n');
  const t0 = Date.now();
  const v = await proveFinding(
    root,
    { severity: "LOW", check: "slow.sh", command: "sh slow.sh", claim: "x" },
    { timeoutMs: 300, clock: proofClock(() => undefined) },
  );
  assert(!v.proven && Date.now() - t0 < 2_000, `(S3) the per-run timeout cuts the run (${v.why})`);
  rmSync(root, { recursive: true, force: true });
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-clock");

/**
 * smoke-tests/test-lean-direct-review — review judges a delivered direct head, and the run reports.
 *
 * `isDirectOnlyRun` names a run whose head came from the direct step and that never reached a decided
 * `verify`. With `PI_ENSEMBLE_LEAN_DIRECT_REVIEW` on (the default) `review` runs on such a head instead
 * of refusing it (the end-to-end row is in `test-lean-direct-verb-fresh.ts`). After either review
 * verdict the machine sends such a run to `handback`: `ci` and `land` need a verified head this route
 * does not make, and `verify` holds no frozen contract to run.
 */
import assert from "node:assert";
import { isDirectOnlyRun, leanDirectReviewEnabled } from "../src/lean-direct-review-switch.ts";
import { next } from "../src/lean/machine.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";

const direct = { key: "1:direct:0", state: "direct", outcome: { kind: "delivered" } } as unknown as Step;
const verify = { key: "1:verify:0", state: "verify", outcome: { kind: "green" } } as unknown as Step;
const fell = { key: "1:direct:0", state: "direct", outcome: { kind: "fell-through" } } as unknown as Step;

assert.equal(isDirectOnlyRun([direct]), true, "a delivered direct head with no verify");
assert.equal(isDirectOnlyRun([direct, verify]), false, "a decided verify makes it an ordinary run");
assert.equal(isDirectOnlyRun([fell]), false, "a fall-through is the classic route");
assert.equal(isDirectOnlyRun([]), false);
console.log("  ✓ isDirectOnlyRun names exactly the delivered-direct, never-verified run");

function runAt(steps: Step[]): LeanRun {
  return {
    state: "review",
    steps,
    counters: { buildAttempts: 1, draft: true },
  } as unknown as LeanRun;
}
for (const kind of ["done", "fixed"] as const) {
  const t = next(runAt([direct]), { kind } as never);
  assert.equal(t.state, "handback", `a direct-only run goes to handback after review ${kind}`);
  const classic = next(runAt([direct, verify]), { kind } as never);
  assert.equal(
    classic.state,
    kind === "done" ? "ci" : "verify",
    `an ordinary run keeps its route after review ${kind}`,
  );
}
console.log("  ✓ after review, a direct-only run reports; an ordinary run keeps its route");

await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_REVIEW: undefined }, async () =>
  assert.equal(leanDirectReviewEnabled(), true),
);
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_REVIEW: "0" }, async () =>
  assert.equal(leanDirectReviewEnabled(), false),
);
console.log("✓ test-lean-direct-review");

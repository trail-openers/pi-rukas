/**
 * smoke-tests/test-lean-direct-review — review judges a delivered direct head, and the run reports.
 *
 * Every run is direct-only: `isDirectOnlyRun` names a run whose head came from the direct step. `review`
 * judges that head with the proof review (the end-to-end row is in `test-lean-direct-verb-fresh.ts`).
 * After its verdict the machine sends the run to `handback` unless its certificate is clean and direct
 * landing is on, and the switch that used to turn the review off is gone: its env var changes nothing.
 */
import assert from "node:assert";
import { isAdoptedRun, isDirectOnlyRun } from "../src/lean-direct-review-switch.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { next } from "../src/lean/machine.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import type { HandlerCtx } from "../src/lean/steps.ts";

const direct = {
  key: "1:direct:0",
  state: "direct",
  outcome: { kind: "delivered" },
} as unknown as Step;
const fell = {
  key: "1:direct:0",
  state: "direct",
  outcome: { kind: "fell-through" },
} as unknown as Step;

assert.equal(isDirectOnlyRun([direct]), true, "a delivered direct head");
assert.equal(isDirectOnlyRun([fell]), false, "a fall-through never reviewed");
assert.equal(isDirectOnlyRun([]), false);
console.log("  ✓ isDirectOnlyRun names exactly the delivered-direct run");

// #2929 — an adoption is a run whose head came from the seeded verdict, not from `direct`; the land
// readers route it under the same rules, so the recognition is the run's own record's shape.
const adoptedStep = {
  key: "1:ready:0",
  state: "ready",
  outcome: { kind: "adopted", adoptedHead: "a".repeat(40) },
} as unknown as Step;
const readyOkStep = { key: "1:ready:0", state: "ready", outcome: { kind: "ok" } } as unknown as Step;
assert.equal(isAdoptedRun([adoptedStep]), true, "the seeded adopted verdict names an adopted run");
assert.equal(isAdoptedRun([readyOkStep]), false, "an ordinary ready is not an adoption");
assert.equal(isAdoptedRun([direct, readyOkStep]), false, "a direct run is not an adopted one");
assert.equal(isAdoptedRun([]), false);
console.log("  ✓ isAdoptedRun names exactly the run carrying the seeded adopted verdict");

function runAt(steps: Step[]): LeanRun {
  return {
    state: "review",
    steps,
    counters: { buildAttempts: 1, draft: true },
  } as unknown as LeanRun;
}
const t = next(runAt([direct]), { kind: "done" } as never);
assert.equal(t.state, "handback", "a direct-only run goes to handback after review done");
assert.throws(() => next(runAt([direct]), { kind: "fixed" } as never), /no transition/);
console.log("  ✓ after review, a direct-only run reports; a fixed verdict has no route");

// The handback after review, through the real `handbackOutcome`: every ending records ORIGIN's head
// (a fix wave may have pushed one the direct step never saw), unverified, with a cause in words.

const DIRECT_HEAD = "a".repeat(40);
const FIX_HEAD = "b".repeat(40);
const deliveredStep = {
  key: "1:direct:0",
  state: "direct",
  startedAt: 1,
  outcome: { kind: "delivered", directHead: DIRECT_HEAD },
} as unknown as Step;
const publishStep = {
  key: "1:publish:0",
  state: "publish",
  startedAt: 2,
  outcome: { kind: "ok", publishedHead: DIRECT_HEAD, draft: true },
} as unknown as Step;
async function handback(kind: "done" | "error") {
  const review = {
    key: "1:review:0",
    state: "review",
    startedAt: 3,
    outcome: { kind, ...(kind === "error" ? { message: "a lens threw after the wave" } : {}) },
  } as unknown as Step;
  let originReads = 0;
  let body = "";
  const ctx = {
    repoRoot: "/nonexistent",
    issue: 7,
    run: { branch: "lean/issue-7" },
    steps: [deliveredStep, publishStep, review],
  } as unknown as HandlerCtx;
  const oc = await handbackOutcome(
    ctx,
    async (_r, _i, b) => {
      body = b;
    },
    async () => {
      originReads++;
      return FIX_HEAD;
    },
  );
  return { oc: oc as Record<string, unknown>, body, originReads };
}
for (const kind of ["done", "error"] as const) {
  const { oc, body, originReads } = await handback(kind);
  assert.equal(originReads, 1, `${kind}: origin is read`);
  assert.equal(oc.shippedHead, FIX_HEAD, `${kind}: origin's head is recorded, not the direct head`);
  assert.equal(oc.shippedVerified, false, `${kind}: unverified`);
  assert.ok(!body.includes("the run ended without recording why"), `${kind}: a cause in words`);
  if (kind !== "error") assert.match(body, /stays a draft because/, `${kind}: the verdict and why`);
}
console.log("  ✓ handback after review records origin's head, unverified, with a cause");
console.log("✓ test-lean-direct-review");

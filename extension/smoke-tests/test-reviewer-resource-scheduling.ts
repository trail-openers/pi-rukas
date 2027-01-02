#!/usr/bin/env bun
/** The adversarial reviewer and lens children share the host resource ceiling. */

import { mock } from "bun:test";
import assert from "node:assert/strict";
import {
  ReviewerSlotError,
  lensHostSlotStats,
  withHostReviewerSlot,
  withLensModelSlot,
} from "../src/lens-model-slots.ts";

let active = 0;
let peak = 0;
const spawn = async (role: string) => {
  active += 1;
  peak = Math.max(peak, active);
  await new Promise((resolve) => setTimeout(resolve, 40));
  active -= 1;
  return { role, ok: true, text: "", toolUses: [], ms: 40, exitCode: 0 };
};

mock.module(new URL("../src/lean/direct-progress.ts", import.meta.url).href, () => ({
  spawnWithDirectProgress: async (_progress: unknown, spec: { role: string }) => spawn(spec.role),
}));

const { makeRunPhase } = await import("../src/adversarial-phase.ts");
const oldHost = process.env.PI_ENSEMBLE_LENS_CONCURRENCY;
const oldModel = process.env.PI_ENSEMBLE_LENS_MODEL_CONCURRENCY;
process.env.PI_ENSEMBLE_LENS_CONCURRENCY = "1";
process.env.PI_ENSEMBLE_LENS_MODEL_CONCURRENCY = "0";
try {
  const phase = makeRunPhase({
    runId: "reviewer-resource-test",
    signal: new AbortController().signal,
    orchestratorJobId: "reviewer-resource-test",
  });
  const adversarial = phase("adversarial-developer", "round-review", "review", undefined);
  const lens = withLensModelSlot("SECURITY", () => spawn("code-review-specialist"));
  await Promise.all([adversarial, lens]);
  assert.equal(peak, 1, "the adversarial reviewer cannot bypass the lens host slot");
  assert.deepEqual(lensHostSlotStats(), { active: 0, queued: 0 }, "both slots are released");
} finally {
  if (oldHost === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LENS_CONCURRENCY");
  else process.env.PI_ENSEMBLE_LENS_CONCURRENCY = oldHost;
  if (oldModel === undefined)
    Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LENS_MODEL_CONCURRENCY");
  else process.env.PI_ENSEMBLE_LENS_MODEL_CONCURRENCY = oldModel;
}

// Direct driver dispatches use the same spawn choke point as the PM tools.
process.env.PI_ENSEMBLE_LENS_CONCURRENCY = "1";
mock.module(new URL("../src/spawn-reviewer-isolation.ts", import.meta.url).href, () => ({
  runWithReviewerTree: async (spec: { role: string }) => spawn(spec.role),
}));
const { dispatchCore } = await import("../src/dispatch.ts");
active = 0;
peak = 0;
const pi = { sendUserMessage: () => undefined } as never;
await Promise.all([
  dispatchCore(pi, { role: "code-review-specialist", prompt: "direct one" }, { skipDeck: true }),
  dispatchCore(pi, { role: "adversarial-developer", prompt: "direct two" }, { skipDeck: true }),
]);
assert.equal(peak, 1, "direct reviewer dispatches share the host slot before tree creation");

// Cancellation removes a queued waiter without invoking its reviewer callback.
active = 0;
peak = 0;
const holder = withHostReviewerSlot(() => spawn("holder"));
const ac = new AbortController();
let ranQueued = false;
const queued = withHostReviewerSlot(async () => {
  ranQueued = true;
  return spawn("queued");
}, ac.signal);
ac.abort();
await assert.rejects(queued, (err) => err instanceof ReviewerSlotError && err.reason === "aborted");
assert.equal(ranQueued, false, "an aborted slot wait never starts a reviewer");
await holder;
const alreadyAborted = new AbortController();
alreadyAborted.abort();
await assert.rejects(
  withHostReviewerSlot(async () => spawn("too-late"), alreadyAborted.signal),
  (err) => err instanceof ReviewerSlotError && err.reason === "aborted",
);
assert.deepEqual(lensHostSlotStats(), { active: 0, queued: 0 }, "abort paths release their slots");

// Abort after the holder releases but before the queued continuation runs.
let releaseHolder!: () => void;
const manualHolder = withHostReviewerSlot(
  () =>
    new Promise<void>((resolve) => {
      releaseHolder = resolve;
    }),
);
const handoffAbort = new AbortController();
let ranHandoff = false;
const handoffQueued = withHostReviewerSlot(async () => {
  ranHandoff = true;
  return spawn("handoff");
}, handoffAbort.signal);
await new Promise((resolve) => setTimeout(resolve, 0));
releaseHolder();
handoffAbort.abort();
await assert.rejects(
  handoffQueued,
  (err) => err instanceof ReviewerSlotError && err.reason === "aborted",
);
await manualHolder;
assert.equal(ranHandoff, false, "a handoff race cannot start an aborted reviewer");
assert.deepEqual(lensHostSlotStats(), { active: 0, queued: 0 }, "handoff abort releases the pool");

if (oldHost === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LENS_CONCURRENCY");
else process.env.PI_ENSEMBLE_LENS_CONCURRENCY = oldHost;
console.log("reviewer resource scheduling tests passed");

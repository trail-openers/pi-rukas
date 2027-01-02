#!/usr/bin/env bun
/** The adversarial reviewer and lens children share the host resource ceiling. */

import { mock } from "bun:test";
import assert from "node:assert/strict";
import { lensHostSlotStats, withLensModelSlot } from "../src/lens-model-slots.ts";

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

console.log("reviewer resource scheduling tests passed");

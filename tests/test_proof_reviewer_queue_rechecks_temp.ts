import assert from "node:assert/strict";
import { __setHostBudget } from "../extension/src/host-resources.ts";
import { lensHostSlotStats, withLensModelSlot } from "../extension/src/lens-model-slots.ts";

const budget = (lensSlots: number) => ({
  cpus: 1,
  cpuSource: "os" as const,
  memoryBytes: 1024 ** 3,
  memorySource: "os" as const,
  cgroup: "none" as const,
  workstreamSlots: 1,
  verifyConcurrency: 1,
  lensSlots,
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate: () => boolean): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return true;
    await sleep(5);
  }
  return false;
}

const oldHost = process.env.PI_ENSEMBLE_LENS_CONCURRENCY;
const oldModel = process.env.PI_ENSEMBLE_LENS_MODEL_CONCURRENCY;
Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LENS_CONCURRENCY");
process.env.PI_ENSEMBLE_LENS_MODEL_CONCURRENCY = "0";
__setHostBudget(budget(1));
let releaseHolder: (() => void) | undefined;
let ranQueued = false;
let queuedSettled = false;
let queued: Promise<unknown> | undefined;
try {
  const holder = withLensModelSlot(
    "SECURITY",
    () =>
      new Promise<void>((resolve) => {
        releaseHolder = resolve;
      }),
  );
  assert.equal(await waitFor(() => lensHostSlotStats().active === 1), true);
  queued = withLensModelSlot("SECURITY", async () => {
    ranQueued = true;
  });
  queued.then(
    () => {
      queuedSettled = true;
    },
    () => {
      queuedSettled = true;
    },
  );
  assert.equal(await waitFor(() => lensHostSlotStats().queued === 1), true);
  __setHostBudget(budget(0));
  releaseHolder?.();
  await waitFor(() => ranQueued || queuedSettled);
  assert.equal(
    ranQueued,
    false,
    "a queued reviewer must be admitted against the current temp capacity, not the stale cap",
  );
  await holder;
  console.log("queued reviewer rechecked temp capacity");
} finally {
  releaseHolder?.();
  __setHostBudget();
  if (oldHost === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LENS_CONCURRENCY");
  else process.env.PI_ENSEMBLE_LENS_CONCURRENCY = oldHost;
  if (oldModel === undefined)
    Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LENS_MODEL_CONCURRENCY");
  else process.env.PI_ENSEMBLE_LENS_MODEL_CONCURRENCY = oldModel;
}

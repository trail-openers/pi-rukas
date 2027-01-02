#!/usr/bin/env bun
/** Cache replay of a producer-shaped degraded investigation finding. */

import { PLAN_DEGRADED_FAILURE, PLAN_KILLED_FAILURE } from "../src/plan-findings.ts";
import {
  GAP_HIGH,
  installCountingDispatch,
  log,
  installForgeStub,
  installOfflineVipuneStub,
  mutateEntry,
  newPlanCache,
  pipeline,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

let exit = 0;
function assert(condition: boolean, message: string) {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

installOfflineVipuneStub();
installForgeStub();

await newPlanCache();
installCountingDispatch(GAP_HIGH);
const dry = await pipeline({ dryRun: true });
await mutateEntry((entry) => {
  const finding = (entry.barrier.findings as { name: string; ok: boolean }[])[0];
  if (entry.reviewed && finding) {
    Object.assign(finding, {
      ok: false,
      delivered: false,
      failure: PLAN_DEGRADED_FAILURE,
      toolUses: [],
      extractedItems: 0,
    });
    delete entry.reviewed.degradedAngles;
    entry.reviewed.failedAngles = [{ name: finding.name, detail: "legacy degraded" }];
  }
});
installCountingDispatch(GAP_HIGH);
const result = await pipeline({ reviewedDigest: dry.reviewedDigest });
assert(
  result.degradedAngles?.[0]?.detail === PLAN_DEGRADED_FAILURE &&
    result.degradedAngles[0].turns === undefined,
  "producer-shaped cache confirm derives degraded disclosure with unknown usage",
);

await newPlanCache();
installCountingDispatch(GAP_HIGH);
const legacyDry = await pipeline({ dryRun: true });
await mutateEntry((entry) => {
  const finding = (entry.barrier.findings as { name: string; ok: boolean }[])[0];
  if (entry.reviewed && finding) {
    Object.assign(finding, {
      ok: false,
      delivered: false,
      failure: PLAN_DEGRADED_FAILURE,
      toolUses: [],
      extractedItems: undefined,
    });
    delete entry.reviewed.degradedAngles;
    entry.reviewed.failedAngles = [{ name: finding.name, detail: "legacy degraded" }];
  }
});
installCountingDispatch(GAP_HIGH);
const legacyResult = await pipeline({ reviewedDigest: legacyDry.reviewedDigest });
assert(
  legacyResult.degradedAngles?.[0]?.detail === PLAN_DEGRADED_FAILURE &&
    legacyResult.degradedAngles[0].turns === undefined,
  "legacy cache confirm derives degraded disclosure with unknown usage",
);

for (const [label, mutateFinding] of [
  [
    "killed delivery marker",
    (finding: Record<string, unknown>) => {
      Object.assign(finding, {
        ok: false,
        delivered: false,
        failure: PLAN_KILLED_FAILURE,
        toolUses: [],
        extractedItems: 0,
      });
    },
  ],
  [
    "contradictory pre-filter count",
    (finding: Record<string, unknown>) => {
      finding.extractedItems = 0;
    },
  ],
] as const) {
  await newPlanCache();
  installCountingDispatch(GAP_HIGH);
  const dry = await pipeline({ dryRun: true });
  await mutateEntry((entry) => {
    const finding = (entry.barrier.findings as Record<string, unknown>[])[0];
    if (entry.reviewed && finding) {
      mutateFinding(finding);
      delete entry.reviewed.degradedAngles;
    }
  });
  installCountingDispatch(GAP_HIGH);
  await pipeline({ reviewedDigest: dry.reviewedDigest });
  assert(log.explore > 0, `${label} is a cache miss and re-dispatches the investigation`);
}

await teardownPlanCache();
console.log(`\nexit ${exit}`);
process.exit(exit);

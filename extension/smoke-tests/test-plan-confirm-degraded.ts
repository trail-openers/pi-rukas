#!/usr/bin/env bun
/** Cache replay of a producer-shaped degraded investigation finding. */

import { PLAN_DEGRADED_FAILURE } from "../src/plan-findings.ts";
import {
  GAP_HIGH,
  installCountingDispatch,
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
    Object.assign(finding, { ok: false, delivered: false, failure: "legacy degraded" });
    delete entry.reviewed.degradedAngles;
    entry.reviewed.failedAngles = [{ name: finding.name, detail: "legacy degraded" }];
  }
});
installCountingDispatch(GAP_HIGH);
const legacyResult = await pipeline({ reviewedDigest: legacyDry.reviewedDigest });
assert(
  legacyResult.degradedAngles?.[0]?.detail === "legacy degraded" &&
    legacyResult.degradedAngles[0].turns === undefined,
  "legacy cache confirm derives degraded disclosure with unknown usage",
);

await teardownPlanCache();
console.log(`\nexit ${exit}`);
process.exit(exit);

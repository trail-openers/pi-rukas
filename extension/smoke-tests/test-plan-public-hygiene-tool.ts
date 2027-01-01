#!/usr/bin/env bun
/** The plan tool refuses private public text before launching a job. */

import { rm } from "node:fs/promises";
import path from "node:path";
import { setPlanDispatch } from "../src/plan-driver.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { type RegisteredPlanTool, registerPlanTool } from "../src/plan-tool.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaks, scratchDir, term } from "./lib/hygiene-denylist-fixture.ts";
import {
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  invokePlanTool,
  makeJobDeliverer,
} from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const tools: RegisteredPlanTool[] = [];
registerPlanTool({
  registerTool(def: RegisteredPlanTool) {
    tools.push(def);
  },
  ...makeJobDeliverer(),
} as never);
installNoPlanCacheStub();
installOfflineVipuneStub();
let dispatches = 0;
setPlanDispatch((() => {
  dispatches++;
  return Promise.resolve({ role: "explore", ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 });
}) as never);

const dir = scratchDir("plan-tool-hygiene-");
await withEnv(
  {
    PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(dir, "absent-denylist"),
    PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
  },
  async () => {
    resetDenylistCacheForTests();
    for (const surface of ["descriptor", "context"] as const) {
      const { text, details } = await invokePlanTool(tools, {
        descriptor:
          surface === "descriptor"
            ? `fix the plan driver in extension/src/plan-driver.ts with enough detail ${term(1)}`
            : "fix the plan driver in extension/src/plan-driver.ts with enough detail",
        context: surface === "context" ? `operator context ${term(1)}` : undefined,
        dryRun: true,
      });
      assert(details.started === false, `tool ${surface}: no job started`);
      assert(
        details.error === "public-hygiene-refused" && details.jobId === undefined,
        `tool ${surface}: discriminated reason and no job id`,
      );
      const failure = details.failure as { reason?: string; detail?: string } | undefined;
      assert(failure?.reason === "public-hygiene-refused", `tool ${surface}: failure reason`);
      assert(text.includes(surface) && text.includes("private network address"), `tool ${surface}: surface and rule`);
      leaks(text, `tool ${surface}: text`);
      leaks(JSON.stringify(details), `tool ${surface}: details`);
    }
  },
);

{
  dispatches = 0;
  const { text, details } = await invokePlanTool(tools, {
    descriptor: "A unique descriptor for the title budget entry-point pin.",
    type: "bug",
    title: "x".repeat(72),
    dryRun: true,
  });
  assert(details.started === false, "AC8: an over-budget caller title starts no job");
  assert(text.includes("77 characters"), "AC8: the type prefix is charged before dispatch");
  assert(dispatches === 0, "AC8: the title refusal dispatches zero children");
}

setPlanDispatch(null);
await rm(dir, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);

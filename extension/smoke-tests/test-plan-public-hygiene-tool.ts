#!/usr/bin/env bun
/** The plan tool refuses private public text before launching a job. */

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
setPlanDispatch((() =>
  Promise.resolve({ role: "explore", ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 })) as never);

{
  const dir = scratchDir("plan-tool-hygiene-");
  await withEnv(
    {
      PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(dir, "absent-denylist"),
      PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
    },
    async () => {
      resetDenylistCacheForTests();
      const { text, details } = await invokePlanTool(tools, {
        descriptor: `fix the plan driver in extension/src/plan-driver.ts with enough detail ${term(1)}`,
        dryRun: true,
      });
      assert(details.started === false, "tool: hygiene refusal starts no job");
      assert(
        details.error === "public-hygiene-refused" && details.jobId === undefined,
        "tool: hygiene refusal has the discriminated reason and no job id",
      );
      assert(
        text.includes("descriptor") && text.includes("private network address"),
        "tool: refusal names the text and rule",
      );
      leaks(text, "tool: hygiene refusal");
      leaks(JSON.stringify(details), "tool: hygiene details");
    },
  );
}

setPlanDispatch(null);
console.log(`\nexit ${exit}`);
process.exit(exit);

#!/usr/bin/env bun
/** Plan input hygiene is a synchronous, pre-git refusal with no term leakage. */

import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { planPublicTextRefusal } from "../src/plan-public-hygiene.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaks, term } from "./lib/hygiene-denylist-fixture.ts";
import { installNoPlanCacheStub, installOfflineVipuneStub } from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

installNoPlanCacheStub();
installOfflineVipuneStub();

const root = await mkdtemp(path.join(os.tmpdir(), "plan-public-hygiene-"));
const repo = path.join(root, "repo");
const bin = path.join(root, "bin");
await mkdir(path.join(repo, ".git"), { recursive: true });
await mkdir(bin, { recursive: true });
const marker = path.join(root, "git-called");
const git = path.join(bin, "git");
await writeFile(git, `#!/bin/sh\nprintf called > ${JSON.stringify(marker)}\n`);
await chmod(git, 0o755);
const env = {
  PATH: `${bin}:${process.env.PATH ?? ""}`,
  PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(root, "absent-denylist"),
  PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
  PI_ENSEMBLE_PLAN_CACHE: undefined,
};

await withEnv(env, async () => {
  resetDenylistCacheForTests();
  for (const surface of ["descriptor", "context"] as const) {
    let dispatches = 0;
    setPlanDispatch((() => {
      dispatches++;
      return Promise.resolve({ role: "explore", ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 });
    }) as never);
    const descriptor =
      surface === "descriptor"
        ? `fix the plan driver in extension/src/plan-driver.ts with enough detail ${term(1)}`
        : "fix the plan driver in extension/src/plan-driver.ts with enough detail";
    const context = surface === "context" ? `operator context ${term(1)}` : undefined;
    const result = await runPlanPipeline(
      { registerTool: () => {} } as never,
      { descriptor, context, dryRun: true },
      repo,
    );
    assert(dispatches === 0, `${surface}: zero children started`);
    assert(result.filingFailure?.reason === "public-hygiene-refused", `${surface}: discriminated reason`);
    assert(
      String(result.filingFailure?.detail).includes(surface) &&
        String(result.filingFailure?.detail).includes("private network address"),
      `${surface}: refusal names the surface and rule`,
    );
    leaks(JSON.stringify(result), `${surface}: result`);
    leaks(renderPlanResult(result, true), `${surface}: rendered result`);
    assert(
      renderPlanResult(result, true).includes("Not filed (by policy)"),
      `${surface}: rendered as a policy refusal`,
    );
  }
  setPlanDispatch(null);
  assert(!existsSync(marker), "no git executable ran before the refusal");
});

await withEnv({ ...env, PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, async () => {
  resetDenylistCacheForTests();
  assert(
    planPublicTextRefusal(`descriptor ${term(1)}`, `context ${term(1)}`) === undefined,
    "the hygiene escape hatch disables both targets",
  );
});

await withEnv({ ...env, PI_ENSEMBLE_PUBLIC_DENYLIST: repo }, async () => {
  resetDenylistCacheForTests();
  const refusal = planPublicTextRefusal(`descriptor ${term(1)}`, undefined);
  assert(refusal?.refusal.includes("private network address") === true, "an unreadable list does not hide an address");
  const crossTarget = planPublicTextRefusal("clean descriptor", `context ${term(1)}`);
  assert(crossTarget?.surface === "context", "an unreadable descriptor does not hide context");
  leaks(refusal?.refusal ?? "", "unreadable list refusal");
  leaks(crossTarget?.refusal ?? "", "cross-target refusal");
});

const mixed = planPublicTextRefusal(`${term(2)} ${term(1)}`, undefined, { state: "absent" });
assert(mixed?.refusal.includes("private network address") === true, "a home path does not mask an address");
leaks(mixed?.refusal ?? "", "mixed-category refusal");

assert(
  planPublicTextRefusal("documentation 192.0.2.10 and clock 10.1:30", undefined, { state: "absent" }) === undefined,
  "documentation ranges and clock shapes remain exempt",
);

await rm(root, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);

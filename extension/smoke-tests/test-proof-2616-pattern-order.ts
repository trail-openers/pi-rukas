#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const base = mkdtempSync("/tmp/proof-2616-pattern-");
const home = path.join(base, "home");
const work = path.join(base, "work");
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
const outside = path.join(base, "outside");
for (const dir of [home, work, scratch, childTmp, outside]) mkdirSync(dir, { recursive: true });
await Bun.write(path.join(outside, "input.txt"), "ordinary text\n");
const env = {
  HOME: home,
  PI_ENSEMBLE_ROLE: "developer",
  PI_ENSEMBLE_WRITE_ROOT: work,
  PI_ENSEMBLE_WRITE_REPO: base,
  PI_ENSEMBLE_WRITE_SCRATCH: scratch,
  PI_ENSEMBLE_CHILD_TMP: childTmp,
  PI_ENSEMBLE_WRITE_FENCE: "0",
  PI_ENSEMBLE_SUBAGENT_MODE: "1",
};

try {
  await withEnv(env, async () => {
    const allowed: string[] = [];
    const cases = [
      { command: `grep -r ${home} -e x`, reason: /recursive search/ },
      { command: `rg ${home} --files`, reason: /recursive search/ },
      { command: `cd ${work} && grep ${outside}/input.txt -e API_TOKEN`, reason: /secret-like variable/ },
    ];
    for (const { command, reason } of cases) {
      const fake = makeFakePi();
      childGuards(fake as unknown as ExtensionAPI);
      const result = await dispatch(fake, "bash", command) as { reason?: string } | undefined;
      if (result === undefined) allowed.push(command);
      else assert.match(result.reason ?? "", reason, command);
    }
    assert.deepEqual(allowed, [], "pattern options after a root must not hide its search");
  });
} finally {
  rmSync(base, { recursive: true, force: true });
}
console.log("✓ pattern-after-root searches are refused");

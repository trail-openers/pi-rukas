#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const base = mkdtempSync("/tmp/proof-2616-time-");
const home = path.join(base, "home");
const work = path.join(base, "work");
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
for (const dir of [home, work, scratch, childTmp]) mkdirSync(dir, { recursive: true });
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
    for (const command of [
      `time -p grep -r x ${home}`,
      `cd ${home} && time -p grep -r x`,
      `cd ${home} && time -p find . -name x`,
    ]) {
      const fake = makeFakePi();
      childGuards(fake as unknown as ExtensionAPI);
      const result = await dispatch(fake, "bash", command) as { reason?: string } | undefined;
      if (result === undefined) allowed.push(command);
      else assert.match(result.reason ?? "", /recursive search/, command);
    }
    assert.deepEqual(allowed, [], "time -p must not hide recursive searches");
  });
} finally {
  rmSync(base, { recursive: true, force: true });
}
console.log("✓ time-prefixed searches are refused");

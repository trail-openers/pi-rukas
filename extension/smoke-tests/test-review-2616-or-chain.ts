#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const base = mkdtempSync("/tmp/r2616-chain-");
const home = path.join(base, "home");
const work = path.join(base, "work");
const scratch = path.join(base, "scratch");
const childTmp = path.join(base, "child-tmp");
for (const dir of [home, work, scratch, childTmp]) mkdirSync(dir, { recursive: true });

try {
  await withEnv({
    HOME: home,
    PI_ENSEMBLE_ROLE: "developer",
    PI_ENSEMBLE_WRITE_ROOT: work,
    PI_ENSEMBLE_WRITE_REPO: base,
    PI_ENSEMBLE_WRITE_SCRATCH: scratch,
    PI_ENSEMBLE_CHILD_TMP: childTmp,
    PI_ENSEMBLE_WRITE_FENCE: "0",
    PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  }, async () => {
    const fake = makeFakePi();
    childGuards(fake as unknown as ExtensionAPI);
    const result = await dispatch(fake, "bash", `cd ${home} || cd ${work} && grep -r x`);
    assert.match(
      (result as { reason?: string } | undefined)?.reason ?? "",
      /recursive search/,
      "a successful cd home must not be forgotten by the following || branch",
    );
  });
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log("✓ || directory tracking refuses the home search");

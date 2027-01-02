#!/usr/bin/env bun
/** Reviewer admission re-reads temp capacity instead of caching the first sample. */

import assert from "node:assert/strict";
import { mock } from "bun:test";

const GIB = 1024 ** 3;
let freeBytes = 8 * GIB;
mock.module(new URL("../src/temp-resources.ts", import.meta.url).href, () => ({
  readTempResources: () => ({ freeBytes, totalBytes: 64 * GIB, filesystem: "other" }),
}));

const { __setHostBudget, hostBudget } = await import("../src/host-resources.ts");
__setHostBudget();
const ample = hostBudget().lensSlots;
freeBytes = 0;
assert(ample > 0, "the initial temp sample admits reviewers");
assert.equal(hostBudget().lensSlots, 0, "a later full temp directory lowers the live budget");
freeBytes = 16 * GIB;
assert(hostBudget().lensSlots > 0, "space freed later admits reviewers again");

console.log("reviewer temp refresh tests passed");

#!/usr/bin/env bun
import assert from "node:assert/strict";
import { directTestFileProblem } from "../src/lean-direct-fold.ts";

const problem = directTestFileProblem(
  "src/__tests__/helper.ts",
  { testDir: "src", testGlob: "*.test.ts" },
  ["src"],
);
assert.equal(
  problem,
  "a directory on its path is a test directory",
  "a nested __tests__ directory remains test-side when the outer source package root is also the configured testDir",
);

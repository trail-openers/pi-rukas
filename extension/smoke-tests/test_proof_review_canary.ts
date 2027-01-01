#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const result = spawnSync("bun", ["extension/smoke-tests/test-plan-replace-replacer.ts"], {
  cwd: process.cwd(),
  encoding: "utf8",
});
assert.equal(
  result.status,
  0,
  `the replacement-string canary must remain green\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
);

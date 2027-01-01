#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const checked = spawnSync(
  "node",
  ["extension/node_modules/typescript/bin/tsc", "--noEmit", "-p", "extension/tsconfig.smoke-tests.json"],
  { cwd: process.cwd(), encoding: "utf8", timeout: 300_000 },
);
assert.equal(
  checked.status,
  0,
  `the lean smoke-test typecheck must pass\n${checked.stdout ?? ""}${checked.stderr ?? ""}`,
);

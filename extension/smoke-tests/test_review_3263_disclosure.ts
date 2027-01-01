#!/usr/bin/env bun
import assert from "node:assert/strict";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const OLD = "FAILED tests/old.py::old - AssertionError";
const PASS = "PASS tests/new.py::new";
const both = `${OLD}\n${PASS}`;

try {
  const r = await gate({
    "fast@head": { code: 1, out: both },
    "fast@base": { code: 1, out: both },
  });
  const names = r.reloaded.preexistingFailures?.fast?.names ?? [];
  assert.ok(
    !names.includes(PASS),
    `a passing line must not be disclosed as a pre-existing failure: ${JSON.stringify(r.reloaded.preexistingFailures)}`,
  );
} finally {
  cleanupRoots();
}

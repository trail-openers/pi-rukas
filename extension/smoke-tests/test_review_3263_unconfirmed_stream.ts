#!/usr/bin/env bun
import assert from "node:assert/strict";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const OLD = "FAILED tests/old.py::old - AssertionError";

try {
  const r = await gate(
    {
      "fast@head": { code: 1, out: "Command failed: lint" },
      "fast@base": { code: 1, out: OLD },
    },
    {
      after: { "fast@head": { code: 1, out: OLD } },
      tierRedAtBase: true,
    },
  );
  assert.notEqual(
    r.verify.verdict,
    "green",
    `the first head red printed only executor residue; the confirming output must not hide it: ${JSON.stringify(r.verify)}`,
  );
} finally {
  cleanupRoots();
}

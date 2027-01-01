#!/usr/bin/env bun
import assert from "node:assert/strict";
import { publishBody } from "../src/lean/publish-body.ts";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const OLD = "FAILED tests/old.py::old - AssertionError";
const PASS = "PASSED tests/new.py::new";

try {
  const r = await gate({
    "fast@head": { code: 1, out: `${OLD}\n${PASS}` },
    "fast@base": { code: 1, out: `${OLD}\n${PASS}` },
  });
  const names = r.reloaded.preexistingFailures?.fast?.names ?? [];
  const body = publishBody({
    issue: 3263,
    spec: defaultSpec(),
    directGreen: "direct gate green",
    preexistingFailures: r.reloaded.preexistingFailures,
    draft: true,
    version: "test",
    models: {},
    baseSha: "a".repeat(40),
    head: "b".repeat(40),
  });
  assert.ok(
    !String(r.verify.reason).includes(PASS) &&
      !names.includes(PASS) &&
      !body.includes(PASS),
    `a passing test must not be disclosed as a pre-existing failure: reason=${String(r.verify.reason)} record=${JSON.stringify(r.reloaded.preexistingFailures)} body=${body}`,
  );
} finally {
  cleanupRoots();
}

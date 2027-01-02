#!/usr/bin/env bun
/** The verify deadline lever is registered everywhere a host reads it. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";

const root = path.resolve(import.meta.dirname, "../..");
const configuration = readFileSync(path.join(root, "docs/configuration.md"), "utf8");
const lean = readFileSync(path.join(root, "docs/lean.md"), "utf8");
const headless = readFileSync(path.join(root, "docs/headless.md"), "utf8");
const name = "PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND";
assert.ok(configuration.includes(name), "configuration.md names the input");
assert.ok(lean.includes(name), "lean.md names the input and its per-spawn rule");
assert.ok(headless.includes("features.verifyDeadlineBound"), "headless.md names the capability");
const input = HEADLESS_INPUTS.find((entry) => entry.name === name);
assert.equal(input?.type, "boolean");
assert.equal(input?.default, true);
const capabilities = buildCapabilities();
assert.ok(capabilities.inputs.some((entry) => entry.name === name));
assert.equal(capabilities.features.verifyDeadlineBound, true);
console.log("✓ test-lean-verify-deadline-docs");

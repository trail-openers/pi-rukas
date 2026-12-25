#!/usr/bin/env bun
/**
 * test-lean-direct-land-switch — `PI_ENSEMBLE_LEAN_DIRECT_LAND` is OFF unless it reads exactly "1".
 * Red until the switch module exists. The module is loaded dynamically so a missing file is an
 * assertion failure here, not a compile error for the whole suite.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_LAND";
const mod = await import("../src/lean-direct-land-switch.ts").catch(() => undefined);
const read = (mod as { leanDirectLandEnabled?: () => boolean } | undefined)?.leanDirectLandEnabled;

assert(typeof read === "function", "the switch module exports leanDirectLandEnabled()");

const prior = process.env[SWITCH];
const seen = (value: string | undefined): boolean | undefined => {
  if (value === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = value;
  return read?.();
};
assert(seen(undefined) === false, "unset -> off");
assert(seen("") === false, "empty -> off");
assert(seen("0") === false, "0 -> off");
assert(seen("true") === false, "true (not the literal 1) -> off");
assert(seen("1") === true, "1 -> on");
if (prior === undefined) delete process.env[SWITCH];
else process.env[SWITCH] = prior;

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-land-switch");

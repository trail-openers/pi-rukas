#!/usr/bin/env bun
// Control fixture for test-assert-exit-code-proof.ts. It is registered in the
// smoke tsconfig with an expected error for the old, always-false arity read.
import { makeAssert } from "../../lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
assert(false, "planted failing row: arity control");
// @ts-expect-error -- deliberate old-form control: arity is not a failure count.
if (failures.length > 0) process.exit(1);

#!/usr/bin/env bun
import { makeAssert } from "../../lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
assert(false, "planted failure-count mutant row");
if (failures.length > 0) process.exit(1);
process.exit(failures.length);

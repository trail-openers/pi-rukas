#!/usr/bin/env bun
// Fixed-form fixture for test-assert-exit-code-proof.ts. The planted row is
// outside every foldingRows window and makeAssert does not consult the ledger.
import { makeAssert } from "../../lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
assert(false, "planted failing row: fixed form");
process.exit(failures());

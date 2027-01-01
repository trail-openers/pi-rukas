#!/usr/bin/env bun
import assert from "node:assert/strict";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const OLD = "FAILED tests/old.py::old - AssertionError";

try {
	const r = await gate(
		{
			"fast@head": { code: 1, out: OLD },
			"fast@base": { code: 2, out: OLD },
		},
		{
			after: { "fast@head": { code: 2, out: OLD } },
		},
	);
	assert.equal(
		r.verify.verdict,
		"red",
		`the first head run exited 1 while the base and confirming run exited 2; the different head failure mode must not be excused: ${JSON.stringify(r.verify)}`,
	);
} finally {
	cleanupRoots();
}

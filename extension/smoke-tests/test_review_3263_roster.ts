#!/usr/bin/env bun
import assert from "node:assert/strict";
import { publishBody } from "../src/lean/publish-body.ts";
import { FAILING_ID, gate } from "./lib/lean-direct-gate-harness.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const shared = {
	code: 1,
	failing: [FAILING_ID],
	out: "FAILED tests/t.py::a - AssertionError",
};

try {
	const r = await gate({ "roster@head": shared, "roster@base": shared });
	assert.equal(
		r.verify.verdict,
		"green",
		`a repeated roster failure should be excused: ${JSON.stringify(r.verify)}`,
	);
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
		[String(r.verify.reason), JSON.stringify(r.reloaded), body].every((text) =>
			text.includes(FAILING_ID),
		),
		`the gate reason, verification record and PR must all name ${FAILING_ID}; reason=${String(r.verify.reason)} record=${JSON.stringify(r.reloaded)} body=${body}`,
	);

	const headOnly = "tests.t::new";
	const mixed = await gate({
		"roster@head": { ...shared, failing: [FAILING_ID, headOnly] },
		"roster@base": shared,
	});
	assert.equal(
		mixed.verify.verdict,
		"red",
		`a head-only roster failure must stay red: ${JSON.stringify(mixed.verify)}`,
	);
	assert.ok(!String(mixed.verify.reason).includes("every leg that ran passed"));
	assert.ok(
		mixed.reloaded.preexistingFailures?.roster?.names.includes(FAILING_ID),
	);
	assert.ok(
		!mixed.reloaded.preexistingFailures?.roster?.names.includes(headOnly),
	);
	const mixedBody = publishBody({
		issue: 3263,
		spec: defaultSpec(),
		preexistingFailures: mixed.reloaded.preexistingFailures,
		draft: true,
		version: "test",
		models: {},
		baseSha: "a".repeat(40),
		head: "b".repeat(40),
	});
	assert.ok(mixedBody.includes(FAILING_ID));
	assert.ok(!mixedBody.includes("direct gate green"));

	const sharedAtCap = "tests.t::shared";
	const baseFailures = [
		...Array.from({ length: 200 }, (_, i) => `tests.t::old${i}`),
		sharedAtCap,
	];
	const capped = await gate({
		"roster@head": {
			code: 1,
			failing: [sharedAtCap, headOnly],
			out: "FAILED tests/t.py::shared",
		},
		"roster@base": {
			code: 1,
			failing: baseFailures,
			out: "FAILED tests/t.py::shared",
		},
	});
	assert.equal(capped.verify.verdict, "red");
	assert.ok(
		capped.reloaded.preexistingFailures?.roster?.names.includes(sharedAtCap),
		`a capped base list must not hide a shared failure: ${JSON.stringify(capped.reloaded)}`,
	);

	const longPrefix = `tests.t::${"x".repeat(200)}`;
	const longNames = [`${longPrefix}a`, `${longPrefix}b`];
	const long = await gate({
		"roster@head": { code: 1, failing: longNames, out: "FAILED long tests" },
		"roster@base": { code: 1, failing: longNames, out: "FAILED long tests" },
	});
	assert.equal(long.verify.verdict, "green");
	assert.deepEqual(long.reloaded.preexistingFailures?.roster?.names, longNames);
} finally {
	cleanupRoots();
}

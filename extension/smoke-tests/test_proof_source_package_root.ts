#!/usr/bin/env bun
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";

const ran = await withEnv(
	{ PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" },
	() =>
		runDirectCase({
			turns: [{ writes: { "tests/helper.py": "VALUE = 2\n" } }],
			directFirst: true,
			maxChildren: 3,
			baseFiles: {
				"app.py": "from tests.helper import VALUE\n",
				"tests/__init__.py": "",
				"tests/helper.py": "VALUE = 1\n",
			},
			telemetryGate: {
				verify: { fast: "true" },
				testDir: "tests",
				testGlob: "test_*.py",
			},
		}),
);
try {
	const direct = ran.result.run.steps.find((step) => step.state === "direct");
	assert.equal(
		direct?.outcome?.kind,
		"delivered",
		"source in a package-root testDir was reverted instead of delivered",
	);
	assert.equal(
		readFileSync(nodePath.join(ran.wt, "tests/helper.py"), "utf8"),
		"VALUE = 2\n",
		"the source edit is missing from the delivered head",
	);
} finally {
	ran.repository.dispose();
}
console.log("source package root kept");

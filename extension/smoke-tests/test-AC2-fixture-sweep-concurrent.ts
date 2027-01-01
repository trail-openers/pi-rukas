#!/usr/bin/env bun
/**
 * The default-route test's out-of-band child and a standalone out-of-band run must
 * be able to sweep at once in the shared fixtures directory. The guard has a test-only
 * barrier: both children plant their names and record them before either is released
 * to sweep. The parent then checks that the two planted sets are disjoint and still
 * present, rather than relying on a lucky scheduling window.
 */
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { FIXTURES, HERE } from "./lib/verify-loop-timing-harness.ts";

const DEFAULT_ROUTE = path.join(
	HERE,
	"test-AC2-fixture-sweep-default-route.ts",
);
const GUARD = path.join(HERE, "test-AC2-fixture-sweep-out-of-band.ts");
const GUARD_TIMEOUT_MS = 30_000;
const BARRIER_TIMEOUT_MS = 10_000;

type Result = { status: number | null; stdout: string; stderr: string };
type Witness = { tag: string; planted: string[] };
type GuardRun = { name: string; done: Promise<Result> };

function runTest(file: string, barrier: string): GuardRun {
	const child = spawn("bun", ["run", path.basename(file)], {
		cwd: HERE,
		env: { ...process.env, PI_TEST_FIXTURE_SWEEP_BARRIER: barrier },
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk: Buffer) => {
		stdout += chunk.toString();
	});
	child.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString();
	});
	const done = new Promise<Result>((resolve) => {
		const timer = setTimeout(() => child.kill("SIGKILL"), GUARD_TIMEOUT_MS);
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ status: null, stdout, stderr: `${stderr}${String(error)}` });
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stdout, stderr });
		});
	});
	return { name: path.basename(file), done };
}

function witnesses(barrier: string): Witness[] {
	const found: Witness[] = [];
	for (const file of readdirSync(barrier).filter((f) => f.endsWith(".json"))) {
		try {
			const value = JSON.parse(
				readFileSync(path.join(barrier, file), "utf8"),
			) as Witness;
			if (typeof value.tag === "string" && Array.isArray(value.planted))
				found.push(value);
		} catch {
			// A reader can win the race with the child's write; retry until the barrier.
		}
	}
	return found;
}

const barrier = mkdtempSync(path.join(tmpdir(), "pi-ac2-fixture-sweep-"));
const runs = [runTest(DEFAULT_ROUTE, barrier), runTest(GUARD, barrier)];
let settled = 0;
for (const run of runs)
	void run.done.then(() => {
		settled += 1;
	});

try {
	const deadline = Date.now() + BARRIER_TIMEOUT_MS;
	let found: Witness[] = [];
	while (Date.now() < deadline && settled < runs.length) {
		found = witnesses(barrier);
		if (found.length === runs.length) break;
		await Bun.sleep(10);
	}
	found = witnesses(barrier);
	assert(
		found.length === runs.length,
		`AC2 concurrent barrier: both runs planted before either swept (found ${found.length} witnesses; settled ${settled})`,
	);
	const names = found.flatMap((w) => w.planted);
	assert(
		new Set(names).size === names.length,
		`AC2 concurrent barrier: the two runs' generated-timing-* names are disjoint (names ${JSON.stringify(names)})`,
	);
	assert(
		new Set(found.map((w) => w.tag)).size === found.length,
		`AC2 concurrent barrier: each run has its own token (tags ${JSON.stringify(found.map((w) => w.tag))})`,
	);
	const missing = found.flatMap((w) =>
		w.planted.filter((name) => !existsSync(path.join(FIXTURES, name))),
	);
	assert(
		missing.length === 0,
		`AC2 concurrent barrier: every planted name is present while both runs are held (missing ${JSON.stringify(missing)})`,
	);
} finally {
	writeFileSync(path.join(barrier, "release"), "release");
}

const results = await Promise.all(runs.map((run) => run.done));
for (const [index, result] of results.entries()) {
	assert(
		result.status === 0,
		`AC2 concurrent ${runs[index]?.name ?? index + 1}: the sweep does not delete the other run's planted names (status ${result.status}; stderr ${JSON.stringify(result.stderr.slice(-500))}; stdout ${JSON.stringify(result.stdout.slice(-500))})`,
	);
}
rmSync(barrier, { recursive: true, force: true });

if (exit !== 0)
	console.log(
		`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`,
	);
process.exit(exit);

#!/usr/bin/env bun
/** AC1: the lean proof reviewer is a developer-role child and needs scratch too. */
import "./lib/cancel-prompts.ts";
import assert from "node:assert";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = mkdtempSync(path.join(os.tmpdir(), "review-2944-proof-seat-"));
const tmp = path.join(root, "tmp");
const slots = path.join(root, "slots");
const records = path.join(root, "records");
const review = path.join(root, "review");
const agent = path.join(root, "agent");
const home = path.join(root, "home");
const cycle = path.join(root, "cycle");
for (const dir of [tmp, slots, records, review, agent, home, cycle]) mkdirSync(dir, { recursive: true });
const stub = path.join(root, "pi-stub.sh");
writeFileSync(stub, `#!/bin/sh
if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi
printf '%s\\n' "$PI_ENSEMBLE_CHILD_SCRATCH" > "$RECORD_DIR/scratch"
IFS= read -r line
printf '%s' "$line" > "$RECORD_DIR/prompt"
if [ -n "$PI_ENSEMBLE_CHILD_SCRATCH" ]; then : > "$PI_ENSEMBLE_CHILD_SCRATCH/probe"; fi
printf '%s\\n' '{"type":"agent_end","messages":[{"role":"assistant","content":[{"type":"text","text":"ok"}]}]}'
`, { mode: 0o755 });

process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
process.env.PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD = "1";
process.env.PI_ENSEMBLE_HOST_SPAWN_CAP = "0";
process.env.PI_ENSEMBLE_HOST_SPAWN_DIR = slots;
process.env.PI_ENSEMBLE_PI_BIN = stub;
process.env.PI_ENSEMBLE_REVIEWER_ISOLATION = "0";
process.env.PI_AGENT_DIR = agent;
process.env.RECORD_DIR = records;
process.env.TMPDIR = tmp;
process.env.HOME = home;

try {
	const { spawnSpecialist } = await import("../src/spawn.ts");
	const result = await spawnSpecialist(
		{ role: "developer", prompt: "proof review", cwd: review },
		{
			processGroup: true,
			reviewerSeat: true,
			writeFence: { root: review, repo: review, scratch: cycle },
		},
	);
	assert.equal(result.ok, true, "the proof-seat stub must finish");
	const scratch = readFileSync(path.join(records, "scratch"), "utf8").trim();
	assert.ok(scratch !== "", "AC1: the proof reviewer must receive PI_ENSEMBLE_CHILD_SCRATCH");
	assert.ok(
		readFileSync(path.join(records, "prompt"), "utf8").includes(scratch),
		"AC1: the proof reviewer brief must name its scratch",
	);
	assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("pi-rukas-")), []);
} finally {
	rmSync(root, { recursive: true, force: true });
}

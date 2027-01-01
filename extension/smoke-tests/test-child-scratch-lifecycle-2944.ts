#!/usr/bin/env bun
/** Real spawn lifecycle for the per-child scratch directory (#2944). */

import "./lib/cancel-prompts.ts";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { withEnv } from "./lib/env-scope.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "child-scratch-life-2944-"));
const tmp = path.join(root, "tmp");
const slots = path.join(root, "slots");
const records = path.join(root, "records");
const review = path.join(root, "review");
const agent = path.join(root, "agent");
const home = path.join(root, "home");
for (const dir of [tmp, slots, records, review, agent, home])
	mkdirSync(dir, { recursive: true });
const stub = path.join(root, "pi-stub.sh");
writeFileSync(
	stub,
	`#!/bin/sh
if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi
printf '%s\\n' "$PI_ENSEMBLE_CHILD_SCRATCH" > "$RECORD_DIR/$$.scratch"
printf '%s\\n' "$PI_ENSEMBLE_CHILD_TMP" > "$RECORD_DIR/$$.tmp"
IFS= read -r line
printf '%s' "$line" > "$RECORD_DIR/$$.prompt"
if [ -n "$PI_ENSEMBLE_CHILD_SCRATCH" ]; then : > "$PI_ENSEMBLE_CHILD_SCRATCH/probe"; fi
case "$STUB_MODE" in
  normal) printf '%s\\n' '{"type":"agent_end","messages":[{"role":"assistant","content":[{"type":"text","text":"ok"}]}]}'; exit 0 ;;
  concurrent) sleep 1; printf '%s\\n' '{"type":"agent_end","messages":[{"role":"assistant","content":[{"type":"text","text":"ok"}]}]}'; exit 0 ;;
  crash) exit 1 ;;
  *) sleep 30; exit 0 ;;
esac
`,
	{ mode: 0o755 },
);

process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
const { spawnSpecialist } = await import("../src/spawn.ts");

type RunOpts = { timeoutMs?: number; abort?: boolean; cwd?: string; isolated?: boolean };
let runId = 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(mode: string, opts: RunOpts = {}): Promise<void> {
	const record = path.join(records, `${mode}-${runId++}`);
	mkdirSync(record, { recursive: true });
	const controller = new AbortController();
	const { abort = false, cwd = review, isolated = false, ...spawnOpts } = opts;
	await withEnv(
		{
			PI_ENSEMBLE_PI_BIN: stub,
			PI_ENSEMBLE_REVIEWER_ISOLATION: isolated ? undefined : "0",
			PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
			PI_AGENT_DIR: agent,
			HOME: home,
			TMPDIR: tmp,
			RECORD_DIR: record,
			STUB_MODE: mode,
		},
		async () => {
			const timer = abort ? setTimeout(() => controller.abort(), 100) : undefined;
			try {
				const result = await spawnSpecialist(
					{ role: "code-review-specialist", prompt: "review", cwd },
					{ processGroup: true, signal: controller.signal, ...spawnOpts },
				);
				assert.equal(result.ok, mode === "normal", `${mode}: child result`);
				if (mode === "timeout") assert.equal(result.killCause, "timeout");
				if (mode === "abort") assert.equal(result.killCause, "abort");
			} finally {
				if (timer) clearTimeout(timer);
			}
		},
	);
	// The stub names its records by PID; this run has exactly one child.
	const names = readdirSync(record).filter((name) => name.endsWith(".scratch"));
	assert.equal(names.length, 1, `${mode}: one scratch record`);
	const id = names[0].slice(0, -".scratch".length);
	const scratch = readFileSync(path.join(record, `${id}.scratch`), "utf8").trim();
	const childTmp = readFileSync(path.join(record, `${id}.tmp`), "utf8").trim();
	const prompt = readFileSync(path.join(record, `${id}.prompt`), "utf8");
	assert.ok(scratch.startsWith(`${childTmp}${path.sep}`), `${mode}: scratch is per-spawn`);
	assert.ok(prompt.includes(scratch), `${mode}: kickoff brief names scratch`);
	assert.ok(!existsSync(scratch), `${mode}: scratch removed`);
	assert.ok(!existsSync(childTmp), `${mode}: per-spawn tree removed`);
}

async function runConcurrent(): Promise<void> {
	const record = path.join(records, "concurrent");
	mkdirSync(record, { recursive: true });
	await withEnv(
		{
			PI_ENSEMBLE_PI_BIN: stub,
			PI_ENSEMBLE_REVIEWER_ISOLATION: "0",
			PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
			PI_AGENT_DIR: agent,
			HOME: home,
			TMPDIR: tmp,
			RECORD_DIR: record,
			STUB_MODE: "concurrent",
		},
		async () => {
			const children = [
				spawnSpecialist({ role: "code-review-specialist", prompt: "one", cwd: review }, { processGroup: true }),
				spawnSpecialist({ role: "adversarial-developer", prompt: "two", cwd: review }, { processGroup: true }),
			];
			try {
				const deadline = Date.now() + 3_000;
				let names: string[] = [];
				while (Date.now() < deadline) {
					names = readdirSync(record).filter((name) => name.endsWith(".scratch"));
					if (names.length === 2) break;
					await sleep(20);
				}
				assert.equal(names.length, 2, "two children allocate two scratch records");
				const dirs = names.map((name) =>
					readFileSync(path.join(record, name), "utf8").trim(),
				);
				assert.equal(new Set(dirs).size, 2, "concurrent children get distinct scratch dirs");
				for (const dir of dirs) assert.ok(existsSync(dir), "both scratch dirs are live together");
			} finally {
				const results = await Promise.all(children);
				assert.ok(results.every((result) => result.ok), "both concurrent children finish");
			}
		},
	);
	const names = readdirSync(record).filter((name) => name.endsWith(".scratch"));
	assert.equal(names.length, 2, "both concurrent children wrote a scratch record");
	for (const name of names) {
		const id = name.slice(0, -".scratch".length);
		const scratch = readFileSync(path.join(record, name), "utf8").trim();
		const childTmp = readFileSync(path.join(record, `${id}.tmp`), "utf8").trim();
		assert.ok(!existsSync(scratch), "each concurrent scratch is removed");
		assert.ok(!existsSync(childTmp), "each concurrent spawn tree is removed");
	}
}

try {
	await run("normal");
	await run("crash");
	await run("timeout", { timeoutMs: 200 });
	await run("abort", { abort: true });
	await runConcurrent();

	// An isolated reviewer writes only to its sanctioned scratch. The reviewed
	// repository must remain byte-clean after the throwaway tree is released.
	const repo = path.join(root, "repo");
	mkdirSync(repo, { recursive: true });
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
	writeFileSync(path.join(repo, "tracked.txt"), "base\n");
	execFileSync("git", ["add", "-A"], { cwd: repo });
	execFileSync(
		"git",
		["-c", "user.email=t@example.com", "-c", "user.name=test", "commit", "-q", "-m", "base"],
		{ cwd: repo },
	);
	await run("normal", { cwd: repo, isolated: true });
	assert.equal(
		execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }),
		"",
		"the reviewed tree has no untracked probe or scratch directory",
	);
	console.log("child scratch lifecycle (#2944): all groups passed");
} finally {
	rmSync(root, { recursive: true, force: true });
}

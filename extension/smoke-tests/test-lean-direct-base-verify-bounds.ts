#!/usr/bin/env bun
/** Bounds and no-answer arms of the pre-dispatch base check. */
import assert from "node:assert";
import { realExec } from "./lib/exec-fake.ts";
import { preDispatchBaseVerify } from "../src/lean-direct-base-verify.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
	tempGitRepo,
	worktreeCommit,
} from "./lib/lean-spec-intake-fixtures.ts";

const repo = tempGitRepo("direct-base-verify-bounds");
try {
	const baseSha = worktreeCommit(repo.dir, { README: "base\n" });
	const timeouts: number[] = [];
	const exec = async (cmd: string, opts: Record<string, unknown> = {}) => {
		if (cmd === "true") timeouts.push(opts.timeout as number);
		return await realExec(cmd, opts);
	};
	const record = await withEnv({ PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "1000" }, () =>
		preDispatchBaseVerify({
			repoRoot: repo.dir,
			issue: 2935,
			baseSha,
			deadlineMs: Date.now() + 5000,
			now: Date.now,
			exec: exec as never,
			timeoutMs: 60_000,
			loadConfig: async () => ({ verify: { fast: "true" } }),
		}),
	);
	assert.equal(record.status, "green");
	assert.equal(timeouts.length, 1, "one fast-tier command ran");
	const timeout = timeouts[0];
	assert(
		timeout !== undefined && timeout > 0 && timeout <= 5000,
		`the fast tier was clamped to the deadline room (got ${String(timeout)}ms)`,
	);

	// A red first run parks even when it consumes the deadline room; no second checkout is needed.
	{
		let clock = 1_700_000_000_000;
		let tierRuns = 0;
		const redExec = async (cmd: string, opts: Record<string, unknown> = {}) => {
			if (cmd === "true") {
				tierRuns += 1;
				clock += 6000;
				throw Object.assign(new Error("red"), {
					code: 1,
					stdout: "base typecheck failed",
					stderr: "",
				});
			}
			return await realExec(cmd, opts);
		};
		const measured = await withEnv({ PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "1000" }, () =>
			preDispatchBaseVerify({
				repoRoot: repo.dir,
				issue: 2935,
				baseSha,
				deadlineMs: clock + 5000,
				now: () => clock,
				exec: redExec as never,
				timeoutMs: 60_000,
				loadConfig: async () => ({ verify: { fast: "true" } }),
			}),
		);
		assert.equal(tierRuns, 1, "exactly one base probe runs");
		assert.equal(measured.status, "red");
		assert.equal(measured.runs, 1);
		assert.equal(measured.parked, true);
		assert.match(measured.reason, /\[baseline-red\]/);
	}

	// The run's injected clock, not the host clock, is the one the record may measure.
	{
		let clock = 1_700_000_000_000;
		const timedExec = async (cmd: string, opts: Record<string, unknown> = {}) => {
			if (cmd === "true") clock += 2500;
			return await realExec(cmd, opts);
		};
		const measured = await preDispatchBaseVerify({
			repoRoot: repo.dir,
			issue: 2935,
			baseSha,
			deadlineMs: undefined,
			now: () => clock,
			exec: timedExec as never,
			timeoutMs: 60_000,
			loadConfig: async () => ({ verify: { fast: "true" } }),
		});
		assert.equal(measured.seconds, 2.5, "the record uses the run's injected clock");
	}

	timeouts.length = 0;
	await withEnv(
		{
			PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS: undefined,
			PI_ENSEMBLE_VERIFY_TIMEOUT_MS: undefined,
		},
		() =>
			preDispatchBaseVerify({
				repoRoot: repo.dir,
				issue: 2935,
				baseSha,
				deadlineMs: undefined,
				now: Date.now,
				exec: exec as never,
				loadConfig: async () => ({ verify: { fast: "true" } }),
			}),
	);
	assert.equal(
		timeouts[0],
		600_000,
		"the fast tier does not inherit the 30-minute tier default",
	);

	await withEnv({ PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS: "1234" }, () =>
		preDispatchBaseVerify({
			repoRoot: repo.dir,
			issue: 2935,
			baseSha,
			deadlineMs: undefined,
			now: Date.now,
			exec: exec as never,
			loadConfig: async () => ({ verify: { fast: "true" } }),
		}),
	);
	assert.equal(timeouts[1], 1234, "the fast-tier environment bound wins");

	const overrideSha = worktreeCommit(repo.dir, {
		".pi/verify-cmd-fast-timeout-ms": "2345\n",
	});
	timeouts.length = 0;
	await withEnv(
		{
			PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS: undefined,
			PI_ENSEMBLE_VERIFY_TIMEOUT_MS: undefined,
		},
		() =>
			preDispatchBaseVerify({
				repoRoot: repo.dir,
				issue: 2935,
				baseSha: overrideSha,
				deadlineMs: undefined,
				now: Date.now,
				exec: exec as never,
				loadConfig: async () => ({ verify: { fast: "true", tierMinutes: 1 } }),
			}),
	);
	assert.equal(
		timeouts[0],
		2345,
		"the committed fast-tier bound wins over the generic tier minutes",
	);

	const unreadable = await preDispatchBaseVerify({
		repoRoot: repo.dir,
		issue: 2935,
		baseSha: "0".repeat(40),
		deadlineMs: undefined,
		now: Date.now,
		exec: exec as never,
		loadConfig: async () => ({ verify: { fast: "true" } }),
	});
	assert.equal(unreadable.status, "unknown");
	assert.match(unreadable.reason, /unreadable/);

	const unprepared = await preDispatchBaseVerify({
		repoRoot: "unused",
		issue: 2935,
		baseSha: "",
		deadlineMs: undefined,
		now: Date.now,
		notConfigured: true,
		exec: (async () => {
			throw new Error("an unprepared check must not execute");
		}) as never,
	});
	assert.equal(unprepared.status, "skipped");
	assert.match(unprepared.reason, /unprepared/);
} finally {
	repo.cleanup();
}

console.log("✓ test-lean-direct-base-verify-bounds");

#!/usr/bin/env bun
/** The direct step checks the base fast tier before buying a developer. */
import nodeAssert from "node:assert/strict";
import {
	type DirectBaseVerifyRecord,
	directBaseVerifyProblem,
} from "../src/lean-direct-base-verify-record.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { type Answer, type Row, gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";
import { preDispatchBaseVerify } from "../src/lean-direct-base-verify.ts";

const { assert, failures } = makeAssert();
const red: Answer[] = [
	{ code: 1, out: "typecheck: base failure" },
	{ code: 1, out: "typecheck: base failure again" },
];

function baseRecord(value: unknown): DirectBaseVerifyRecord {
	return value as DirectBaseVerifyRecord;
}

/** The red row's dispatch assertion, shared with the fixture-mutant observation. */
function assertZeroDispatch(r: Row): void {
	nodeAssert.equal(
		r.prompts.length,
		0,
		`(red base) no developer or finisher was dispatched (${r.prompts.length})`,
	);
}

// One red observation parks before the first developer, without a confirming probe.
{
	const r = await gate({}, { verify: { fast: "typecheck" }, baseVerify: red });
	assertZeroDispatch(r);
	assert(
		r.outcome.kind === "fell-through",
		`(red base) the direct step fell through (${String(r.outcome.kind)})`,
	);
	assert(
		String(r.outcome.reason).includes("[baseline-red]") &&
			String(r.outcome.reason).includes("typecheck: base failure"),
		`(red base) the hand-off names the baseline cause and failing output (${String(r.outcome.reason)})`,
	);
	assert(
		String(r.handback.report).includes("typecheck: base failure"),
		"(red base) the posted hand-back carries the failing output tail",
	);
	assert(
		r.runs === "fast@base",
		`(red base) exactly one base probe ran (${r.runs})`,
	);
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "red" &&
			record.runs === 1 &&
			record.parked === true &&
			record.seconds >= 0,
		`(red base) the record carries the red and its wall time (${JSON.stringify(record)})`,
	);
}

// A green base pays for one fast-tier probe and reaches the developer exactly as before.
{
	const r = await gate({}, { verify: { fast: "typecheck" }, baseVerify: [{}] });
	assert(
		r.outcome.kind === "delivered",
		`(green base) the direct step delivered (${String(r.outcome.kind)})`,
	);
	assert(
		r.prompts.length === 2,
		`(green base) the first child and finisher ran (${r.prompts.length})`,
	);
	assert(
		r.runs === "fast@base roster@head fast@head",
		`(green base) one added fast@base leg and no suite run (${r.runs})`,
	);
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "green" && record.runs === 1 && record.seconds >= 0,
		`(green base) the record distinguishes green and quotes its wall time (${JSON.stringify(record)})`,
	);
	const persisted = baseRecord(r.reloadedOutcome.directBaseVerify);
	assert(
		persisted.status === "green" && persisted.seconds === record.seconds,
		`(green base) the measured record survives the durable run record (${JSON.stringify(persisted)})`,
	);
}

// The pre-dispatch probe runs the project's setup hook in its base checkout.
{
	const hookRepo = tempGitRepo("direct-base-verify-hook");
	try {
		const baseSha = worktreeCommit(hookRepo.dir, {
			".pi/worktree-setup": "#!/bin/sh\ntouch generated.txt\n",
		});
		const record = await preDispatchBaseVerify({
			repoRoot: hookRepo.dir,
			issue: 2935,
			baseSha,
			deadlineMs: undefined,
			now: Date.now,
			exec: gitExec,
			timeoutMs: 5_000,
			loadConfig: async () => ({ verify: { fast: "test -f generated.txt" } }),
		});
		assert(
			record.status === "green" && record.runs === 1,
			`(base probe hook) the hook-generated input makes the base green (${JSON.stringify(record)})`,
		);
	} finally {
		hookRepo.cleanup();
	}
}

// A green answer on a would-be second probe is never requested after a red.
{
	const r = await gate({}, { baseVerify: [red[0] ?? {}, {}] });
	assertZeroDispatch(r);
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "red" &&
			record.runs === 1 &&
			record.parked === true &&
			String(r.outcome.reason).includes("[baseline-red]"),
		`(red base) the record parks after one red (${JSON.stringify(record)})`,
	);
}

// An unreadable probe is reported and never silently read as green.
{
	const r = await gate({}, { baseVerify: [{ killed: true }] });
	assert(r.prompts.length > 0, "(unreadable base) the developer still ran");
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "unknown" && record.reason.includes("unreadable"),
		`(unreadable base) the record says unreadable, not green (${JSON.stringify(record)})`,
	);
}

// No fast tier is a named skip, not a fallback to the offline suite.
{
	const r = await gate({}, { verify: { fast: "" }, baseVerify: red });
	assert(r.prompts.length > 0, "(no fast tier) the developer still ran");
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "skipped" &&
			record.runs === 0 &&
			record.reason.includes("no verify.fast"),
		`(no fast tier) the skip is named and no probe ran (${JSON.stringify(record)})`,
	);
}

// The verify-gate switch is a named skip, not an implicit green.
{
	const r = await withEnv({ PI_ENSEMBLE_VERIFY: "0" }, () =>
		gate({}, { baseVerify: red }),
	);
	assert(r.prompts.length > 0, "(verify gate off) the developer still ran");
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "skipped" &&
			record.reason.includes("PI_ENSEMBLE_VERIFY=0"),
		`(verify gate off) the skip names the switch (${JSON.stringify(record)})`,
	);
}

// The baseline-probe switch also recognises the documented false spelling.
{
	const r = await withEnv({ PI_ENSEMBLE_DEVELOP_BASELINE_PROBE: "false" }, () =>
		gate({}, { baseVerify: red }),
	);
	assert(r.prompts.length > 0, "(probe switch false) the developer still ran");
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "skipped" &&
			record.reason.includes("PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=false"),
		`(probe switch false) the skip names the switch (${JSON.stringify(record)})`,
	);
}

// The fixture mutant skips the pre-check; the original red-row assertion must fail under it.
{
	const r = await gate(
		{},
		{ verify: { fast: "typecheck" }, baseVerify: red, skipBaseVerify: true },
	);
	nodeAssert.throws(
		() => assertZeroDispatch(r),
		/no developer or finisher was dispatched/,
		"(mutant) the original zero-dispatch assertion observed its failure",
	);
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "skipped" &&
			record.reason.includes("PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=0"),
		`(mutant) the disabled probe is recorded as a skip (${JSON.stringify(record)})`,
	);
}

// The durable field admits one red probe and refuses a second, confirming run.
assert(
	directBaseVerifyProblem({
		status: "green",
		runs: 1,
		seconds: 0,
		reason: "ok",
	}) === undefined &&
		directBaseVerifyProblem({
			status: "red",
			runs: 1,
			seconds: 0,
			reason: "bad",
			parked: true,
		}) === undefined &&
		directBaseVerifyProblem({
			status: "red",
			runs: 2,
			seconds: 0,
			reason: "bad",
			parked: true,
		}) !== undefined,
	"(record) a red records one parked probe, not two runs",
);

cleanupRoots();
process.exit(failures());

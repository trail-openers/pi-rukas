#!/usr/bin/env bun
/** The direct step checks the base fast tier before buying a developer. */
import {
	type DirectBaseVerifyRecord,
	directBaseVerifyProblem,
} from "../src/lean-direct-base-verify-record.ts";
import { withEnv } from "./lib/env-scope.ts";
import { type Answer, gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const red: Answer[] = [
	{ code: 1, out: "typecheck: base failure" },
	{ code: 1, out: "typecheck: base failure again" },
];

function baseRecord(value: unknown): DirectBaseVerifyRecord {
	return value as DirectBaseVerifyRecord;
}

// Two red observations in fresh base checkouts park before the first developer.
{
	const r = await gate({}, { verify: { fast: "typecheck" }, baseVerify: red });
	assert(
		r.prompts.length === 0,
		`(red base) no developer or finisher was dispatched (${r.prompts.length})`,
	);
	assert(
		r.outcome.kind === "fell-through",
		`(red base) the direct step fell through (${String(r.outcome.kind)})`,
	);
	assert(
		String(r.outcome.reason).includes("[baseline-red]") &&
			String(r.outcome.reason).includes("typecheck: base failure again"),
		`(red base) the hand-off names the baseline cause and failing output (${String(r.outcome.reason)})`,
	);
	assert(
		String(r.handback.report).includes("typecheck: base failure again"),
		"(red base) the posted hand-back carries the failing output tail",
	);
	assert(
		r.runs === "fast@base fast@base",
		`(red base) exactly two base probes ran (${r.runs})`,
	);
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "red" &&
			record.runs === 2 &&
			record.parked === true &&
			record.seconds >= 0,
		`(red base) the record carries the confirmed red and its wall time (${JSON.stringify(record)})`,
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

// The pre-dispatch probe uses dependency links, never the project's setup hook.
{
	const r = await gate({}, { baseVerify: [{}], setupHook: "exit 7" });
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "green",
		`(base probe hook) the pre-check did not execute the failing setup hook (${JSON.stringify(record)})`,
	);
}

// A red that the second probe does not confirm is a note, not a baseline-red park.
{
	const r = await gate({}, { baseVerify: [red[0] ?? {}, {}] });
	assert(r.prompts.length > 0, "(unconfirmed red) the developer still ran");
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "unknown" &&
			record.runs === 2 &&
			record.parked === undefined,
		`(unconfirmed red) the record does not claim a confirmed red (${JSON.stringify(record)})`,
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
		record.status === "skipped" && record.reason.includes("PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=false"),
		`(probe switch false) the skip names the switch (${JSON.stringify(record)})`,
	);
}

// The fixture mutant skips the pre-check; the red row's zero-dispatch assertion would fail here.
{
	const r = await gate({}, { verify: { fast: "typecheck" }, baseVerify: red, skipBaseVerify: true });
	const zeroDispatch = r.prompts.length === 0;
	assert(
		!zeroDispatch,
		"(mutant) skipping the pre-check lets the developer run on a red base",
	);
	const record = baseRecord(r.outcome.directBaseVerify);
	assert(
		record.status === "skipped" &&
			record.reason.includes("PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=0"),
		`(mutant) the disabled probe is recorded as a skip (${JSON.stringify(record)})`,
	);
}

// The durable field refuses a red that does not have two confirming runs.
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
		}) !== undefined,
	"(record) a one-run red is not a valid baseline park",
);

cleanupRoots();
process.exit(failures());

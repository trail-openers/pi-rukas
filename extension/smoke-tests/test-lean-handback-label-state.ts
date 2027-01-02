#!/usr/bin/env bun
/** Label outcome persistence and handoff-event/result projections. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Forge } from "../src/forge.ts";
import { leanHandoff } from "../src/headless/work-lean-handoff.ts";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import {
	type LeanRun,
	type Outcome,
	type Step,
	createRun,
	loadRun,
	saveRun,
} from "../src/lean/state.ts";
import {
	applyAttentionLabel,
	applyAttentionLabelDetailed,
	makeHandoffEmittedEvent,
	verifyHandoffLabel,
} from "../src/work-driver-handoff-post.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const ISSUE = 7;
const BASE = "0123456789abcdef0123456789abcdef01234567";

function reportRun(
	outcome: Outcome,
	channel?: "host",
	state: "handback" | "decline" = "handback",
): LeanRun {
	const step: Step = {
		key: `${ISSUE}:${state}:0`,
		state,
		startedAt: 1,
		endedAt: 2,
		outcome: { ...outcome, ...(channel === undefined ? {} : { channel }) },
	};
	return {
		...createRun({
			issue: ISSUE,
			version: "test",
			models: {},
			baseSha: BASE,
			branch: "lean/issue-7",
		}),
		state: state === "decline" ? "not-ready" : "handed-back",
		steps: [step],
	};
}

// The classic boolean helpers still verify through the same read-back.
{
	const forge = {
		labelCreate: async () => undefined,
		labelAdd: async () => {},
		issueView: async () => ({ labels: [{ name: "needs-human-attention" }] }),
	} as unknown as Forge;
	assert(
		await applyAttentionLabel(forge, "issue", ISSUE, "test"),
		"classic label helper applies",
	);
	assert(
		await verifyHandoffLabel(forge, "issue", ISSUE),
		"classic verification reads the label",
	);
	const createFailure = {
		labelCreate: async () => {
			throw new Error("create refused");
		},
		labelAdd: async () => {},
		issueView: async () => ({ labels: [] }),
	} as unknown as Forge;
	const created = await applyAttentionLabelDetailed(
		createFailure,
		"issue",
		ISSUE,
		"test",
	);
	assert(
		!created.applied && created.reason === "create refused",
		"create failure keeps its reason",
	);
	const addFailure = {
		labelCreate: async () => undefined,
		labelAdd: async () => {
			throw new Error("add refused");
		},
	} as unknown as Forge;
	const added = await applyAttentionLabelDetailed(
		addFailure,
		"issue",
		ISSUE,
		"test",
	);
	assert(
		!added.applied && added.reason === "add refused",
		"add failure keeps its reason",
	);
	const verifyFailure = {
		labelCreate: async () => undefined,
		labelAdd: async () => {},
		issueView: async () => {
			throw new Error("verify refused");
		},
	} as unknown as Forge;
	const verified = await applyAttentionLabelDetailed(
		verifyFailure,
		"issue",
		ISSUE,
		"test",
	);
	assert(
		!verified.applied && verified.reason === "verify refused",
		"verify failure keeps its reason",
	);
}

// The event and result project the same per-target verdict and bounded reason.
{
	const success = makeHandoffEmittedEvent({
		at: 1,
		commentUrl: undefined,
		labelApplied: true,
		issueLabelApplied: true,
		handoffBodyPath: "",
		body: "body",
		state: { pipelineState: {} } as never,
		consolidated: false,
		delivery: "dispatch",
		targetType: "issue",
		targetNumber: ISSUE,
	});
	assert(
		success.issueLabelApplied === true && success.prLabelApplied === undefined,
		"event stamps only the issue label",
	);
	const failure = makeHandoffEmittedEvent({
		at: 1,
		commentUrl: undefined,
		labelApplied: false,
		issueLabelApplied: false,
		issueLabelReason: "label refused",
		handoffBodyPath: "",
		body: "body",
		state: { pipelineState: {} } as never,
		consolidated: false,
		delivery: "dispatch",
		targetType: "issue",
		targetNumber: ISSUE,
	});
	assert(
		failure.issueLabelApplied === false &&
			failure.issueLabelReason === "label refused",
		"event carries the label failure reason",
	);
	assert(
		failure.delivery === "dispatch" &&
			failure.targetType === "issue" &&
			failure.targetNumber === ISSUE,
		"event stamps the forge target provenance",
	);
	const boundedEvent = makeHandoffEmittedEvent({
		at: 1,
		commentUrl: undefined,
		labelApplied: false,
		issueLabelApplied: false,
		issueLabelReason: `ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0 ${"x".repeat(600)}`,
		handoffBodyPath: "",
		body: "body",
		state: { pipelineState: {} } as never,
		consolidated: false,
	});
	assert(
		boundedEvent.issueLabelReason !== undefined &&
			boundedEvent.issueLabelReason.length <= 500 &&
			!boundedEvent.issueLabelReason.includes("ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0"),
		"event reason is redacted and clipped at the producer",
	);
	const succeeded = leanHandoff(
		reportRun({
			kind: "done",
			reason: "handback comment posted",
			posted: true,
			labelAttempted: true,
			labelApplied: true,
			report: "body",
		}),
		undefined,
	);
	assert(
		succeeded?.labelApplied === true && succeeded.labelReason === undefined,
		"result carries the label success",
	);
	const projected = leanHandoff(
		reportRun({
			kind: "done",
			reason: "handback comment posted",
			posted: true,
			labelAttempted: true,
			labelApplied: false,
			labelReason: "label refused",
			report: "body",
		}),
		undefined,
	);
	assert(
		projected?.labelApplied === false &&
			projected.labelReason === "label refused",
		"result carries the label failure reason",
	);
	const bounded = leanHandoff(
		reportRun({
			kind: "done",
			reason: "handback comment posted",
			posted: true,
			labelAttempted: true,
			labelApplied: false,
			labelReason: `ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0 ${"x".repeat(600)}`,
			report: "body",
		}),
		undefined,
	);
	assert(
		bounded?.labelReason !== undefined &&
			bounded.labelReason.length <= 500 &&
			!bounded.labelReason.includes("ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0"),
		"result reason is redacted and clipped",
	);
	const unposted = leanHandoff(
		reportRun({
			kind: "done",
			reason: "handback comment NOT posted",
			posted: false,
			report: "body",
		}),
		undefined,
	);
	assert(
		unposted?.bodyError === "not-recorded" &&
			unposted.labelReason === undefined,
		"failed comment has no label reason or event",
	);
	const host = leanHandoff(
		reportRun(
			{ kind: "done", posted: false, channel: "host", report: "body" },
			"host",
		),
		undefined,
	);
	assert(
		host?.labelApplied === false && host.labelSkipped === "host-channel",
		"host result keeps its label decline",
	);
	const legacyDecline = leanHandoff(
		reportRun(
			{ kind: "done", posted: true, reason: "not-ready comment posted", attention: "issue-closed" },
			undefined,
			"decline",
		),
		undefined,
	);
	assert(
		legacyDecline?.labelApplied === false &&
			legacyDecline.labelSkipped === "issue-closed" &&
			legacyDecline.labelReason === undefined,
		"legacy decline keeps its closed-issue decline without a label reason",
	);
}

// The three fields survive a save/load round trip and are refused on decline.
{
	const dir = mkdtempSync(path.join(tmpdir(), "lean-label-state-"));
	const outcome: Outcome = {
		kind: "done",
		posted: true,
		labelAttempted: true,
		labelApplied: false,
		labelReason: "why",
	};
	saveRun(dir, reportRun(outcome));
	const loaded = loadRun(dir, ISSUE);
	assert(
		loaded?.steps[0]?.outcome?.labelAttempted === true &&
			loaded?.steps[0]?.outcome?.labelApplied === false &&
			loaded?.steps[0]?.outcome?.labelReason === "why",
		"label outcome survives save/load",
	);
	saveRun(
		dir,
		reportRun({
			...outcome,
			labelReason: `ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0 ${"x".repeat(600)}`,
		}),
	);
	const boundedLoaded = loadRun(dir, ISSUE);
	assert(
		boundedLoaded?.steps[0]?.outcome?.labelReason !== undefined &&
			boundedLoaded.steps[0].outcome.labelReason.length <= 500 &&
			!boundedLoaded.steps[0].outcome.labelReason.includes(
				"ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0",
			),
		"load rebuilds a bounded, redacted label reason",
	);
	assert(
		outcomeProblem(outcome, "decline") !== undefined,
		"decline refuses handback label fields",
	);
	assert(
		outcomeProblem({ ...outcome, channel: "host" }, "handback") !== undefined,
		"host refuses handback label fields",
	);
	const declineDir = mkdtempSync(path.join(tmpdir(), "lean-label-decline-"));
	saveRun(declineDir, reportRun(outcome, undefined, "decline"));
	let refusedAtLoad = false;
	try {
		loadRun(declineDir, ISSUE);
	} catch {
		refusedAtLoad = true;
	}
	assert(refusedAtLoad, "load refuses handback label fields on a decline step");
	rmSync(declineDir, { recursive: true, force: true });
	rmSync(dir, { recursive: true, force: true });
}

process.exit(failures());

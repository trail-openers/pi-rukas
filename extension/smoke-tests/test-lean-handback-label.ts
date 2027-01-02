#!/usr/bin/env bun
/** Lean handback delivery: labels, channels, and the classic report headings. */
import {
	forgeDecline,
	forgeHandback,
	hostDecline,
	hostHandback,
} from "../src/lean-report.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackBody, handbackOutcome } from "../src/lean/handback.ts";
import { setLeanCommentPoster, setLeanLabelPoster } from "../src/lean/io.ts";
import { type Outcome, type Step, createRun } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { container, fakeForge, scripted } from "./lib/lean-fake-forge.ts";

const { assert, failures } = makeAssert();
const ISSUE = 7;
const BASE = "0123456789abcdef0123456789abcdef01234567";

function context(repoRoot: string, steps: Step[] = []): HandlerCtx {
	const run = createRun({
		issue: ISSUE,
		version: "test",
		models: {},
		baseSha: BASE,
		branch: "lean/issue-7",
	});
	return {
		repoRoot,
		issue: ISSUE,
		run: { ...run, steps },
		steps,
		stepKey: `${ISSUE}:handback:0`,
		now: () => 1,
	};
}

// The body uses the classic headings without allowing child prose to become structure.
{
	const body = handbackBody(ISSUE, {
		needed: "still needed",
		branch: "lean/issue-7",
		pr: { kind: "none" },
	});
	for (const heading of [
		"## ⏸ Cap hit — needs human attention",
		"### What was attempted",
		"### Inspect further",
	])
		assert(body.includes(heading), `handback heading: ${heading}`);
	assert(
		body.split("\n", 1)[0] === "work-lean: issue #7 is handed back — this is still needed:",
		"the handback body keeps its established first line",
	);
}

// An unrecognised label-leg result is never evidence that the label was applied.
{
	const outcome = await handbackOutcome(
		context("."),
		async () => {},
		undefined,
		undefined,
		async () => undefined,
	);
	assert(
		outcome.posted === true &&
			outcome.labelAttempted === true &&
			outcome.labelApplied === false &&
			typeof outcome.labelReason === "string",
		"an undefined label result fails closed with a reason",
	);
}

// The production forge handback posts first, then creates/adds/verifies the issue label.
for (const arm of ["success", "label-failure", "comment-failure"] as const) {
	const forge = fakeForge("github", "ticket");
	const at = container(forge);
	if (arm === "label-failure") forge.set({ failLabel: true });
	if (arm === "comment-failure") forge.set({ failComment: true });
	let outcome: Outcome | undefined;
	await withEnv({ ...forge.env }, async () => {
		outcome = await forgeHandback(at.dir, ISSUE, context(at.dir));
	});
	const state = forge.read();
	const labels = state.calls.filter((call) => call.includes("--add-label"));
	if (arm === "comment-failure") {
		assert(
			outcome?.posted === false,
			"comment failure keeps the not-delivered outcome",
		);
		assert(labels.length === 0, "comment failure makes no label call");
		assert(
			outcome?.labelReason === undefined,
			"comment failure has no label reason",
		);
	} else {
		assert(outcome?.posted === true, `${arm}: the comment posted`);
		assert(outcome?.labelAttempted === true, `${arm}: the label was attempted`);
		assert(labels.length === 1, `${arm}: one issue label add`);
		if (arm === "success") {
			assert(
				outcome?.labelApplied === true,
				"forge success records labelApplied",
			);
			assert(
				state.labels.issue?.includes("needs-human-attention") === true,
				"forge success verifies the label",
			);
		} else {
			assert(
				outcome?.labelApplied === false,
				"label failure records labelApplied false",
			);
			assert(
				outcome?.labelReason?.includes("label refused") === true,
				"label failure carries the forge message",
			);
		}
	}
	at.cleanup();
	forge.cleanup();
}

// The label poster wraps only the add operation and its undo restores the forge adapter.
{
	const forge = fakeForge("github", "ticket");
	const at = container(forge);
	const calls: Array<[number, string]> = [];
	const undo = setLeanLabelPoster(async (issue, label) => {
		calls.push([issue, label]);
		forge.set({ labels: { issue: [label] } });
	});
	await withEnv({ ...forge.env }, async () => {
		const outcome = await forgeHandback(at.dir, ISSUE, context(at.dir));
		assert(
			outcome.labelApplied === true,
			"label poster success resolves the leg",
		);
	});
	undo();
	assert(
		calls.length === 1 &&
			calls[0]?.[0] === ISSUE &&
			calls[0]?.[1] === "needs-human-attention",
		"label poster receives issue and label",
	);
	at.cleanup();
	forge.cleanup();
}

// A failing recorder drives the failure arm and its text is redacted and clipped.
{
	const forge = fakeForge("github", "ticket");
	const at = container(forge);
	const undo = setLeanLabelPoster(async () => {
		throw new Error(
			`recorder refused ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0 ${"x".repeat(600)}`,
		);
	});
	let outcome: Outcome | undefined;
	await withEnv({ ...forge.env }, async () => {
		outcome = await forgeHandback(at.dir, ISSUE, context(at.dir));
	});
	undo();
	assert(
		outcome?.labelApplied === false && outcome.labelAttempted === true,
		"failing label recorder records the failure",
	);
	assert(
		outcome?.labelReason !== undefined && outcome.labelReason.length <= 500,
		"label reason is clipped to 500 characters",
	);
	assert(
		!outcome?.labelReason?.includes("ghp_aB3dE5fG7hJ9kL1mN2pQ4rS6tU8v_0"),
		"label reason is redacted",
	);
	at.cleanup();
	forge.cleanup();
}

// An unresolvable forge is reported after the comment, without calling the add recorder.
{
	const forge = fakeForge("github", "ticket");
	const at = container(forge);
	const undoComment = setLeanCommentPoster(async () => {});
	const calls: Array<[number, string]> = [];
	const undoLabel = setLeanLabelPoster(async (issue, label) => {
		calls.push([issue, label]);
	});
	let outcome: Outcome | undefined;
	await withEnv({ ...forge.env, PI_ENSEMBLE_FORGE: "none" }, async () => {
		outcome = await forgeHandback(at.dir, ISSUE, context(at.dir));
	});
	undoLabel();
	undoComment();
	assert(
		outcome?.posted === true &&
			outcome.labelAttempted === true &&
			outcome.labelApplied === false,
		"missing forge keeps the posted handback and records the label failure",
	);
	assert(
		outcome?.labelReason?.includes("no forge adapter") === true,
		"missing forge reason names the adapter",
	);
	assert(calls.length === 0, "missing forge makes no label add call");
	at.cleanup();
	forge.cleanup();
}

// Host handback and both decline arms never touch the label.
{
	const forge = fakeForge("github", "ticket");
	const at = container(forge);
	const labelCalls: Array<[number, string]> = [];
	const undoLabel = setLeanLabelPoster(async (issue, label) => {
		labelCalls.push([issue, label]);
	});
	let outcome: Outcome | undefined;
	await withEnv(
		{ ...forge.env, PI_ENSEMBLE_HANDOFF_CHANNEL: "host" },
		async () => {
			outcome = await hostHandback(at.dir, ISSUE, context(at.dir));
		},
	);
	undoLabel();
	assert(
		forge.read().calls.every((call) => !call.includes("--add-label")) &&
			labelCalls.length === 0,
		"host handback makes no label call or recorder call",
	);
	assert(
		outcome?.labelAttempted === undefined &&
			outcome?.labelApplied === undefined &&
			outcome?.labelReason === undefined &&
			outcome?.attention === undefined,
		"host handback has no label outcome fields",
	);
	at.cleanup();
	forge.cleanup();
}
for (const channel of ["forge", "host"] as const) {
	const forge = fakeForge("github", "ticket");
	const at = container(forge);
	const steps: Step[] = [
		{
			key: "7:ready:0",
			state: "ready",
			startedAt: 1,
			outcome: { kind: "fail", failedRules: ["rule"] },
		},
	];
	let outcome: Outcome | undefined;
	await withEnv(
		{ ...forge.env, PI_ENSEMBLE_HANDOFF_CHANNEL: channel },
		async () => {
			const ctx = context(at.dir, steps);
			outcome =
				channel === "host"
					? hostDecline(ISSUE, steps)
					: await forgeDecline(at.dir, ISSUE, steps);
		},
	);
	assert(
		forge.read().calls.every((call) => !call.includes("--add-label")),
		`${channel} decline makes no label call`,
	);
	assert(
		outcome?.labelAttempted === undefined &&
			outcome?.labelApplied === undefined &&
			outcome?.labelReason === undefined &&
			outcome?.attention === undefined,
		`${channel} decline has no label outcome fields`,
	);
	at.cleanup();
	forge.cleanup();
}

// A closed issue keeps the existing deliberate skip: no label write, and the
// result says why rather than reporting a failed apply.
{
	const forge = fakeForge("github", "ticket");
	forge.set({ closed: true });
	const at = container(forge);
	const r = await scripted(forge, at, {
		ready: async () => ({ kind: "infra" as const, reason: "derive failed" }),
	});
	const outcome = r.run.steps.at(-1)?.outcome;
	assert(
		r.issue?.handoff?.labelApplied === false &&
			r.issue.handoff.labelSkipped === "issue-closed" &&
			outcome?.attention === "issue-closed" &&
			outcome.labelAttempted === undefined,
		"closed handback keeps its issue-closed skip",
	);
	assert(
		forge.read().calls.every((call) => !call.includes("--add-label") && !call.includes("add_labels=")),
		"closed handback makes no label call",
	);
	at.cleanup();
	forge.cleanup();
}

// The production reporting wiring, not just the outcome helper: a real lean run
// posts first, then applies and verifies the issue label on both forge adapters.
for (const name of ["github", "gitlab"] as const) {
	for (const arm of ["success", "label-failure"] as const) {
		const forge = fakeForge(name, "ticket");
		if (arm === "label-failure") forge.set({ failLabel: true });
		const at = container(forge);
		const r = await scripted(forge, at, {
			ready: async () => ({ kind: "infra" as const, reason: "derive failed" }),
		});
		const outcome = r.run.steps.at(-1)?.outcome;
		const handoff = r.issue?.handoff;
		assert(
			r.code === 10 &&
				r.state === "handed-back" &&
				outcome?.kind === "done" &&
				outcome.labelAttempted === true &&
				outcome.labelApplied === (arm === "success"),
			`${name}, ${arm}: the real handback keeps its verdict and label outcome`,
		);
		assert(
			handoff?.labelApplied === (arm === "success") &&
				(arm === "success" || handoff.labelReason?.includes("label refused") === true),
			`${name}, ${arm}: the result projects the label verdict and reason`,
		);
		assert(
			forge.read().calls.filter((call) => call.includes("--add-label") || call.includes("add_labels=")).length === 1,
			`${name}, ${arm}: exactly one issue label add`,
		);
		at.cleanup();
		forge.cleanup();
	}
}

process.exit(failures());

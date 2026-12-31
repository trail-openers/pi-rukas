#!/usr/bin/env bun
/** Round-1 review regressions for the guard-refusal repetition cap. */

import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyDispatchOutcome } from "../src/adversarial-classify.ts";
import { infraFailureResult } from "../src/adversarial-retry.ts";
import { formatSingleReport } from "../src/async-jobs-report.ts";
import {
	type RefusalLoopEntry,
	clipRefusalCommand,
	createRefusalLoopCounter,
	refusalLoopLogPath,
} from "../src/refusal-loop.ts";
import { capKillAttribution, createCapSession } from "../src/spawn-caps.ts";
import { createRefusalLoopParent } from "../src/spawn-refusal-loop.ts";
import type { DispatchResult } from "../src/types.ts";

let failures = 0;
function assert(condition: boolean, message: string): void {
	if (condition) console.log(`✓ ${message}`);
	else {
		console.error(`✗ ${message}`);
		failures++;
	}
}

function captured(args: unknown[]): RefusalLoopEntry[] {
	const entries: RefusalLoopEntry[] = [];
	const counter = createRefusalLoopCounter({
		write: (entry) => entries.push(entry),
	});
	for (const arg of args) counter.observe("bash", arg);
	return entries;
}

function at(entries: RefusalLoopEntry[], index: number): RefusalLoopEntry {
	const entry = entries[index];
	if (!entry) throw new Error(`missing refusal fixture at ${index}`);
	return entry;
}

function writeEntries(dir: string, entries: RefusalLoopEntry[]): void {
	for (const entry of entries) {
		appendFileSync(
			refusalLoopLogPath(dir),
			`${JSON.stringify(entry)}\n`,
			"utf8",
		);
	}
}

function parentFor(
	dir: string,
	killed: string[],
): ReturnType<typeof createRefusalLoopParent> {
	return createRefusalLoopParent({
		logDir: dir,
		childExited: () => false,
		kill: () => killed.push("SIGTERM"),
		pollMs: 0,
	});
}

// A synthesized adversarial result must retain the evidence used by its report.
{
	const evidence = {
		tool: "bash",
		fingerprint: "bash normalized",
		count: 5,
		command: "gh pr merge 5 --squash",
	};
	const original: DispatchResult = {
		role: "adversarial-developer",
		ok: false,
		text: "child narrative",
		toolUses: [],
		ms: 1,
		exitCode: 143,
		killCause: "refusal-loop",
		refusalLoopEvidence: evidence,
		loopEvidence: { ...evidence, kind: "refusal" },
	};
	const synthesized = infraFailureResult(
		1,
		"review",
		original,
		classifyDispatchOutcome(original),
		{
			start: 0,
			usage: undefined,
			lastTranscript: undefined,
			lastModel: undefined,
			toRoundRecords: () => [],
		},
	);
	assert(
		synthesized.refusalLoopEvidence?.command === evidence.command,
		"infra result keeps refusal evidence",
	);
	assert(
		synthesized.loopEvidence?.kind === "refusal",
		"infra result keeps refusal loop evidence",
	);
	const report = formatSingleReport(
		"review-fix",
		"adversarial-loop",
		synthesized,
	);
	assert(
		report.includes(evidence.command),
		"infra report names the repeated command",
	);
	assert(
		!report.includes("unknown × ?"),
		"infra report does not fall back to unknown evidence",
	);
}

// The parent must aggregate by a worker-independent identity, not by the
// first-seen path tokens emitted by independent child counters.
{
	const dir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-identity-"));
	try {
		const first = at(
			captured([{ command: "ls /tmp/prior" }, { command: "ls /tmp/target" }]),
			1,
		);
		const second = at(captured([{ command: "ls /tmp/target" }]), 0);
		const killed: string[] = [];
		const parent = parentFor(dir, killed);
		writeEntries(dir, [first, second, first, second, first]);
		parent.poll();
		assert(
			killed.length === 1,
			"same command from independent workers reaches the stop threshold",
		);
		parent.cleanup();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// Different absolute paths must remain different commands even when two
// workers would both label their first path <P1>.
{
	const dir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-paths-"));
	try {
		const a = at(captured([{ command: "ls /tmp/a" }]), 0);
		const b = at(captured([{ command: "ls /tmp/b" }]), 0);
		const killed: string[] = [];
		const parent = parentFor(dir, killed);
		writeEntries(dir, [a, b, a, b, a]);
		parent.poll();
		assert(killed.length === 0, "different paths do not share a refusal count");
		parent.cleanup();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// JSON.parse creates an own __proto__ property. Canonicalisation must not
// invoke the legacy prototype setter and collapse this with {}.
{
	const dir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-proto-"));
	try {
		const plain = at(captured([{}]), 0);
		const proto = at(captured([JSON.parse('{"__proto__":{"x":1}}')]), 0);
		const killed: string[] = [];
		const parent = parentFor(dir, killed);
		writeEntries(dir, [plain, proto, plain, proto, plain]);
		parent.poll();
		assert(
			killed.length === 0,
			"__proto__ arguments remain distinct from empty arguments",
		);
		parent.cleanup();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// Credentials must not be persisted in the child log or rendered in reports.
{
	const secret = "ghp_abcdefghijklmnopqrstuvwxyz01234567";
	const entry = at(captured([{ command: `echo token=${secret}` }]), 0);
	assert(
		!JSON.stringify(entry).includes(secret),
		"child log record does not retain the credential",
	);
	const clipped = clipRefusalCommand(`echo token=${secret}`);
	assert(
		!clipped.includes(secret) && clipped.includes("[REDACTED]"),
		"report command redacts the credential",
	);
}

// The last record can be written immediately before exit. A final attribution
// poll must record the cap without trying to kill an already-reaped child.
{
	const dir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-exit-"));
	try {
		let exited = false;
		const killed: string[] = [];
		const child = {
			kill: (signal: string) => killed.push(signal),
			stdin: undefined,
		};
		const session = createCapSession({
			role: "ops",
			child: child as never,
			totalTokens: () => 0,
			timedOut: () => false,
			inactivityKilled: () => false,
			toolInactivityKilled: () => false,
			aborted: () => false,
			capKillGraceMs: 0,
			childExited: () => exited,
			refusalLoopLogDir: dir,
			refusalLoopPollMs: 0,
		});
		const entry: RefusalLoopEntry = {
			tool: "bash",
			fingerprint: "bash command",
			count: 1,
			command: "gh pr merge 5 --squash",
		};
		writeEntries(dir, [entry, entry, entry, entry]);
		session.pollRefusalLoop?.();
		exited = true;
		writeEntries(dir, [entry]);
		const result: DispatchResult = {
			role: "ops",
			ok: true,
			text: "finished",
			toolUses: [],
			ms: 1,
			exitCode: 0,
		};
		capKillAttribution(session, { role: "ops" }, 0, () => {}, result);
		assert(
			session.refusalLoopKilled?.() === true,
			"final refusal record is drained after exit",
		);
		assert(
			result.killCause === "refusal-loop",
			"final refusal record supplies the named cause",
		);
		assert(
			result.refusalLoopEvidence?.count === 5,
			"final refusal evidence has the threshold count",
		);
		assert(
			result.ok === false,
			"a refusal cap cannot remain a normal completion",
		);
		assert(killed.length === 0, "the exited child is not signalled again");
		session.cleanup();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

console.log(`\nexit ${failures === 0 ? 0 : 1}`);
process.exit(failures === 0 ? 0 : 1);

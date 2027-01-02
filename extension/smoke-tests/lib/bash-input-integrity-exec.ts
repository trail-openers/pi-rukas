/**
 * Exec-backed guard checks for the bash-input integrity sweep.
 *
 * These guards judge an agent command but do not execute that command. The
 * checks therefore pin the payload-bearing input at each handler boundary and
 * the exact read-only gh/git commands the guards forward to their executors.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Handler, makeFakePi } from "../test-child-guards-helpers.ts";
import { commandOf } from "./argv-shell.ts";
import { BASH_INPUT_EXEC_PAYLOAD } from "./bash-input-integrity-corpus.ts";

type Fake = ReturnType<typeof makeFakePi>;
type Check = (condition: boolean, message: string) => void;
type BashEvent = {
	toolName: string;
	input: Record<string, unknown>;
};

async function invoke(handler: Handler, event: BashEvent): Promise<void> {
	try {
		await handler(event, { hasUI: false });
	} catch {
		// A throwing guard is a hold, not permission to execute a rewritten input.
	}
}

async function driveOne(
	fake: Fake,
	input: Record<string, unknown>,
	name: string,
	check: Check,
): Promise<void> {
	const event: BashEvent = { toolName: "bash", input };
	const original = input.command;
	for (const [index, handler] of (fake.handlers.tool_call ?? []).entries()) {
		const before = event.input?.command;
		check(
			before === original,
			`${name}: handler ${index} was handed a changed command`,
		);
		await invoke(handler, event);
		check(
			event.input?.command === before,
			`${name}: handler ${index} changed the command`,
		);
	}
	check(
		event.input?.command === original,
		`${name}: command differs after the complete chain`,
	);
}

export async function execBackedChecks(check: Check): Promise<void> {
	const { registerPublicHygieneGuard, resetPublicHygieneRegistrationForTests } =
		await import("../../src/public-hygiene-guard.ts");
	const { registerMergeGuard } = await import("../../src/merge-guard.ts");

	resetPublicHygieneRegistrationForTests();
	const hygieneFake = makeFakePi();
	const hygieneCalls: string[] = [];
	const hygieneRemoteRead = "git remote get-url origin";
	const hygieneVisibilityRead =
		"gh api repos/example-owner/example-repo --jq .private";
	const hygieneReads = [hygieneRemoteRead, hygieneVisibilityRead];
	registerPublicHygieneGuard(hygieneFake as unknown as ExtensionAPI, {
		execFn: async (command: string, opts?: { argv?: string[] }) => {
			const forwarded = commandOf(command, opts);
			hygieneCalls.push(forwarded);
			if (forwarded === hygieneRemoteRead) {
				return { stdout: "https://github.com/example-owner/example-repo.git" };
			}
			if (forwarded === hygieneVisibilityRead) return { stdout: "false" };
			throw new Error("offline integrity fixture");
		},
		readDenylist: () => ({ state: "ok", entries: [] }),
	});
	const hygieneCommand = `gh issue comment 1 --body '${BASH_INPUT_EXEC_PAYLOAD}'`;
	const hygieneInput: Record<string, unknown> = { command: hygieneCommand };
	await driveOne(
		hygieneFake,
		hygieneInput,
		"public-hygiene exec-backed row",
		check,
	);
	check(
		hygieneInput.command === hygieneCommand,
		"public-hygiene: input command was rewritten",
	);
	check(
		JSON.stringify(hygieneCalls) === JSON.stringify(hygieneReads),
		`public-hygiene: forwarded subprocess reads differ (${JSON.stringify(hygieneCalls)})`,
	);

	const mergeFake = makeFakePi();
	const mergeCalls: string[] = [];
	const mergePrRead =
		"gh pr view 12 --json headRefName,headRefOid,baseRefName,author,labels";
	const mergeReads = [
		mergePrRead,
		"git config --get remote.origin.url",
		"git config --get remote.upstream.url",
		"git remote",
	];
	registerMergeGuard(mergeFake as unknown as ExtensionAPI, {
		execFn: async (command: string, opts?: { argv?: string[] }) => {
			const forwarded = commandOf(command, opts);
			mergeCalls.push(forwarded);
			if (forwarded === mergePrRead) {
				return {
					stdout: JSON.stringify({
						headRefName: "feature/x",
						headRefOid: "a".repeat(40),
						baseRefName: "main",
						author: { login: "octocat" },
						labels: [],
					}),
				};
			}
			throw new Error("offline integrity fixture");
		},
		forgeOpts: { env: { ...process.env, PI_ENSEMBLE_FORGE: "github" } },
	});
	const mergeCommand = `gh pr merge 12 --subject '${BASH_INPUT_EXEC_PAYLOAD}'`;
	const mergeInput: Record<string, unknown> = { command: mergeCommand };
	await driveOne(mergeFake, mergeInput, "merge-guard exec-backed row", check);
	check(
		mergeInput.command === mergeCommand,
		"merge-guard: input command was rewritten",
	);
	check(
		JSON.stringify(mergeCalls) === JSON.stringify(mergeReads),
		`merge-guard: forwarded subprocess reads differ (${JSON.stringify(mergeCalls)})`,
	);
	resetPublicHygieneRegistrationForTests();
}

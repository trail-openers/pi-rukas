#!/usr/bin/env bun
import assert from "node:assert/strict";
import { directOutcome } from "../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { type Step, createRun } from "../src/lean/state.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { ON_SPEC_BODY } from "./lib/lean-direct-on-arm.ts";
import { git } from "./lib/lean-review-fixtures.ts";
import { fakeGhDir, withStubForge } from "./lib/lean-seed-fixtures.ts";
import {
	tempGitRepo,
	worktreeCommit,
} from "./lib/lean-spec-intake-fixtures.ts";

const repo = tempGitRepo("review-base-abort");
try {
	const baseSha = worktreeCommit(repo.dir, { README: "base\n" });
	const wt = specifyWorktreePath(repo.dir, 7);
	git(repo.dir, "worktree", "add", "-q", "-b", "lean/issue-7", wt, baseSha);
	const current: Step = { key: "7:direct:0", state: "direct", startedAt: 1 };
	const run = createRun({
		issue: 7,
		version: "test",
		models: {},
		baseSha,
		branch: "lean/issue-7",
	});
	run.state = "direct";
	run.steps = [current];
	const controller = new AbortController();
	const ctx: HandlerCtx = {
		repoRoot: repo.dir,
		issue: 7,
		run,
		steps: run.steps,
		stepKey: current.key,
		now: () => 1,
		signal: controller.signal,
	};
	const config = {
		buildRow: {},
		verify: { fast: "sleep 1; echo base-green", full: "true" },
	};
	const abortTimer = setTimeout(() => controller.abort(), 50);
	const deps: DirectStepDeps = {
		exec: gitExec,
		ensureTree: async () => {
			controller.abort();
			return { wt, linked: [] };
		},
		configure: async () => config,
		arm: () => ({ opts: {}, fired: () => undefined }),
		buildAttempts: 0,
		maxBuildAttempts: 4,
		verifyDeps: {
			exec: gitExec,
			loadConfig: async () => config,
			fetchIssueBody: async () => ON_SPEC_BODY,
			timeoutMs: 5_000,
		},
		dispatch: async () => {
			throw new Error("an interrupted base check must not dispatch");
		},
	};
	const outcome = await withStubForge(fakeGhDir(ON_SPEC_BODY), () =>
		directOutcome(ctx, deps),
	);
	clearTimeout(abortTimer);
	assert.notEqual(
		(outcome as { directBaseVerify?: { status?: string } }).directBaseVerify
			?.status,
		"green",
		"an interrupted base probe is not recorded as a green verdict",
	);
} finally {
	repo.cleanup();
}

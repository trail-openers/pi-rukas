#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { runDirectAttempt } from "../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { headSha } from "../src/lean/build-git.ts";
import { MAX_BUILD_ATTEMPTS } from "../src/lean/machine.ts";
import { parsePiSpec, renderPiSpec } from "../src/lean/spec.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import {
	ensureSpecifyWorktreeWithProvision,
	specifyBranch,
} from "../src/lean/specify-tree.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { onGitEnv, spawnGit } from "./lib/lean-direct-git.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";

const answer = (ok: boolean): DispatchResult =>
	({
		role: "developer",
		ok,
		text: "done",
		toolUses: [],
		stopReason: "end_turn",
	}) as DispatchResult;
function write(dir: string, rel: string, text: string): void {
	const target = path.join(dir, rel);
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, text);
}

await withEnv(onGitEnv(), async () => {
	const repo = originRepo({ files: { "src/a.ts": "base\n" } });
	try {
		const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
		const issue = 2927;
		const branch = specifyBranch("", issue);
		const own = await ensureSpecifyWorktreeWithProvision(execp, {
			repoRoot: repo.repoRoot,
			issue,
			fromRef: base,
			branch,
			allowAheadOfBase: true,
		});
		const headBefore = await headSha(execp, own.wt);
		const parsed = parsePiSpec(
			renderPiSpec({
				problem: "Preserve checkpointed work.",
				size: "S",
				criteria: [{ id: "AC1", text: "preserve it", verify: "test" }],
			} as PiSpec),
		);
		assert(parsed.ok);
		let dispatches = 0;
		const deps: DirectStepDeps = {
			exec: (cmd, o) => execp(cmd, o ?? {}),
			ensureTree: (o) => ensureSpecifyWorktreeWithProvision(execp, o),
			configure: async () => ({ verify: {} }),
			arm: () => ({ opts: {}, fired: () => undefined }),
			dispatch: async (spec: DispatchSpec) => {
				const cwd = spec.cwd ?? "";
				if (dispatches++ === 0) {
					write(cwd, "src/a.ts", "checkpoint\n");
					spawnGit(cwd, "add", "-A");
					spawnGit(cwd, "commit", "-q", "-m", "wip: checkpoint");
				} else {
					write(cwd, "src/a.ts", "stashed edit\n");
					spawnGit(cwd, "stash", "push", "-m", "finisher edit");
					write(cwd, "src/a.ts", "newer committed edit\n");
					spawnGit(cwd, "add", "-A");
					spawnGit(cwd, "commit", "-q", "-m", "newer concern");
				}
				return answer(true);
			},
			buildAttempts: 0,
			maxBuildAttempts: MAX_BUILD_ATTEMPTS,
		};
		const verdict = await runDirectAttempt(
			{
				repoRoot: repo.repoRoot,
				issue,
				exec: deps.exec,
				now: () => 1700000000000,
				run: {
					branch,
					baseSha: base,
					deadlineMs: undefined,
					notConfigured: true,
				},
			},
			deps,
			own.wt,
			headBefore,
			parsed.spec,
		);
		assert.equal(verdict.kind, "delivered");
		assert.equal(
			spawnGit(repo.repoRoot, "show", `${verdict.head}:src/a.ts`),
			"newer committed edit",
		);
	} finally {
		repo.dispose();
	}
});

#!/usr/bin/env bun
/**
 * A push does not change the directory of a later publish segment. These two
 * regressions drive the guard directly: a relative body file must be read after
 * `cd`, and `gh` must resolve its origin in that same segment.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pushGitCwd } from "../src/public-hygiene-cwd.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import type { ExecFn } from "../src/worktree.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const PUSH = ["pu", "sh"].join("");
const TERM = "example-private-host";
const denylist = () => ({
	state: "ok" as const,
	entries: [
		{
			line: 1,
			kind: "literal" as const,
			test: (text: string) => text.includes(TERM),
		},
	],
});

// The body-file operand belongs to the cd segment, not to the earlier push.
{
	const work = mkdtempSync(path.join(tmpdir(), "hygiene-chain-body-"));
	mkdirSync(path.join(work, "sub"));
	writeFileSync(path.join(work, "body.md"), "clean\n");
	writeFileSync(path.join(work, "sub", "body.md"), `${TERM}\n`);
	const command = `git ${PUSH} https://example.invalid/acme/repo.git main && cd sub && gh pr create --body-file body.md`;
	const exec = (async (_command: string, options?: { argv?: string[] }) => {
		if (
			options?.argv?.[0] === "rev-parse" &&
			options.argv[1] === "--show-toplevel"
		) {
			return { stdout: `${work}\n` };
		}
		return { stdout: "" };
	}) as ExecFn;
	try {
		const decision = await inspectCommand(
			command,
			pushGitCwd(work, command),
			exec,
			denylist,
			{
				pushVerb: PUSH,
			},
		);
		assert(
			decision?.verdict.kind === "denylist",
			"the body file after cd is read from the cd directory and checked",
		);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

// The later gh publish must use its own origin, not the push's origin.
{
	const work = "/work";
	const command = `git ${PUSH} origin main && cd sub && gh pr create --body ${TERM}`;
	let urlReads = 0;
	const exec = (async (
		_command: string,
		options?: { argv?: string[]; cwd?: string },
	) => {
		const argv = options?.argv ?? [];
		if (argv[0] === "rev-parse" && argv[1] === "--show-toplevel") {
			return { stdout: `${options?.cwd}\n` };
		}
		if (argv[0] === "remote" && argv.length === 1)
			return { stdout: "origin\n" };
		if (argv[0] === "remote" && argv[1] === "get-url") {
			urlReads++;
			if (urlReads === 1) return { stdout: "not a repository URL" };
			if (urlReads === 2) {
				return {
					stdout: options?.cwd?.endsWith("/sub")
						? "https://github.com/acme/public.git"
						: "https://github.com/acme/private.git",
				};
			}
		}
		return { stdout: "https://example.invalid/acme/repo.git\n" };
	}) as ExecFn;
	const visibilityRepos: string[] = [];
	const decision = await inspectCommand(
		command,
		pushGitCwd(work, command),
		exec,
		denylist,
		{
			pushVerb: PUSH,
			visibility: async (target) => {
				visibilityRepos.push(target.repo);
				return target.repo === "private";
			},
		},
	);
	assert(
		decision?.verdict.kind === "denylist",
		"the dirty gh body is checked when its actual repository is public",
	);
	assert(
		visibilityRepos.length === 1 && visibilityRepos[0] === "public",
		"the gh publish after cd resolves its origin in the cd directory",
	);
}

process.exit(exit);

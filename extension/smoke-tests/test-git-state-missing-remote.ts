#!/usr/bin/env bun
/** Regression tests for branches whose own remote-tracking ref is absent. */
import { gitStateLine } from "../src/git-state.ts";
import { git, mkRepo } from "./lib/git-state-report-fixtures.ts";
import { trackedTempDir } from "./lib/git-test-env.ts";

let exit = 0;
function assert(condition: boolean, message: string) {
	if (condition) console.log(`✓ ${message}`);
	else {
		console.error(`✗ ${message}`);
		exit = 1;
	}
}

function commit(dir: string, message: string) {
	git(
		dir,
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		message,
	);
}

function repoWithPushedMain(): string {
	const bare = trackedTempDir("git-state-missing-remote-bare-");
	git(bare, "init", "-q", "--bare");
	const dir = mkRepo();
	git(dir, "remote", "add", "origin", bare);
	git(dir, "branch", "-M", "main");
	git(dir, "push", "-q", "-u", "origin", "main");
	return dir;
}

// AC1: history already reachable from origin/main is not unpushed work.
{
	const dir = repoWithPushedMain();
	for (let i = 0; i < 3; i++) commit(dir, `main ${i}`);
	git(dir, "push", "-q", "origin", "main");
	git(
		dir,
		"checkout",
		"-q",
		"-b",
		"feature/missing-remote",
		"--track",
		"origin/main",
	);
	commit(dir, "one local commit");
	const line = await gitStateLine(dir);
	assert(
		line.includes("1 commit(s) not on any remote"),
		`only the commit on no remote is counted (got: ${line})`,
	);
}

// AC2: deleting the branch's own remote copy does not make merged history unpushed.
{
	const dir = repoWithPushedMain();
	git(
		dir,
		"checkout",
		"-q",
		"-b",
		"feature/deleted-remote",
		"--track",
		"origin/main",
	);
	commit(dir, "merged on main");
	git(dir, "push", "-q", "origin", "HEAD:feature/deleted-remote");
	git(dir, "push", "-q", "origin", "HEAD:main");
	git(dir, "push", "-q", "origin", "--delete", "feature/deleted-remote");
	git(dir, "fetch", "-q", "--prune", "origin");
	assert(
		git(
			dir,
			"for-each-ref",
			"--format=%(refname)",
			"refs/remotes/origin/feature/deleted-remote",
		)
			.toString()
			.trim() === "",
		"fixture has no origin/feature/deleted-remote tracking ref",
	);
	assert(
		git(dir, "rev-list", "--count", "HEAD", "--not", "--remotes")
			.toString()
			.trim() === "0",
		"fixture commits are all on a remote",
	);
	const line = await gitStateLine(dir);
	assert(
		!/\d+ commit\(s\) not on/.test(line),
		`no missing-commit footer for history on origin/main (got: ${line})`,
	);
	assert(
		line.includes(
			'upstream is "origin/main", not "origin/feature/deleted-remote"',
		),
		`the mismatched upstream is still named (got: ${line})`,
	);
}

process.exit(exit);

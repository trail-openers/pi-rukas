import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";

const repo = mkdtempSync(path.join(tmpdir(), "required-output-subdir-"));
const subdir = path.join(repo, "src");
const git = (args: string[]) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
try {
	git(["init", "-q"]);
	git(["config", "user.email", "proof@example.com"]);
	git(["config", "user.name", "proof"]);
	mkdirSync(subdir);
	writeFileSync(path.join(subdir, "tracked.txt"), "base\n");
	git(["add", "-A"]);
	git(["commit", "-q", "-m", "base"]);
	const base = git(["rev-parse", "HEAD"]).trim();
	clearJobsForTesting();
	const handle = startJob({ sendUserMessage: () => undefined } as never, {
		label: "ops",
		role: "ops",
		cwd: subdir,
		ownerKind: "driver",
		requiredOutputBase: base,
		requiredOutputs: [
			{
				name: "Changed files",
				verify: "changed-files",
				expected: ["src/tracked.txt", "src/new.txt"],
			},
		],
		work: async () => {
			writeFileSync(path.join(subdir, "tracked.txt"), "child\n");
			writeFileSync(path.join(subdir, "new.txt"), "new\n");
			return {
				role: "ops",
				ok: true,
				text: "Task complete",
				toolUses: [],
				ms: 1,
				exitCode: 0,
			};
		},
	});
	const result = await handle.completion;
	assert.equal(
		result.ok,
		true,
		"changed-file verification must use one path format from a subdirectory cwd",
	);
} finally {
	clearJobsForTesting();
	rmSync(repo, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";

const repo = mkdtempSync(path.join(tmpdir(), "proof-changed-files-claim-"));
const git = (args: string[]): string =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
try {
	git(["init", "-q"]);
	git(["config", "user.email", "proof@example.com"]);
	git(["config", "user.name", "proof"]);
	mkdirSync(path.join(repo, "src"));
	writeFileSync(path.join(repo, "src/tracked.ts"), "base\n");
	git(["add", "-A"]);
	git(["commit", "-q", "-m", "base"]);
	const base = git(["rev-parse", "HEAD"]).trim();
	const pi = { sendUserMessage: () => undefined } as never;
	const handle = startJob(pi, {
		label: "developer",
		role: "ops",
		cwd: repo,
		requiredOutputs: [{ name: "Changed files", verify: "changed-files" }],
		requiredOutputBase: base,
		work: async () => ({
			role: "ops",
			ok: true,
			text: "Task complete\n\n## Changed files\nsrc/not-in-the-diff.ts\n",
			toolUses: [],
			ms: 1,
			exitCode: 0,
		}),
	});
	const result = await handle.completion;
	assert.equal(
		result.ok,
		false,
		"a child-claimed changed-file item that is absent from the git diff must not be accepted",
	);
	assert.equal(
		result.requiredOutputCheck?.checks?.some(
			(row) =>
				row.name === "Changed files" && row.verification === "not-verified",
		),
		true,
	);
} finally {
	clearJobsForTesting();
	rmSync(repo, { recursive: true, force: true });
}

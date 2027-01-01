import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import { withEnv } from "./lib/env-scope.ts";
import { e2eAgentEndLine } from "./lib/lean-direct-e2e-seats.ts";

const root = mkdtempSync(path.join(tmpdir(), "proof-child-nested-import-"));
const nested = path.join(root, "nested");
const capture = path.join(root, "captured");
const pi = path.join(root, "pi-stub");
const prompt = path.join(
	process.cwd(),
	"dist",
	"prompts",
	"standard",
	"developer.md",
);
let madePrompt = false;
try {
	if (!existsSync(prompt)) {
		mkdirSync(path.dirname(prompt), { recursive: true });
		writeFileSync(prompt, "test prompt\n");
		madePrompt = true;
	}
	mkdirSync(path.join(root, "proj"), { recursive: true });
	writeFileSync(path.join(root, "pyproject.toml"), "");
	writeFileSync(path.join(root, "proj", "__init__.py"), "n = 1\n");
	mkdirSync(path.join(nested, "src", "proj"), { recursive: true });
	writeFileSync(path.join(nested, "pyproject.toml"), "");
	writeFileSync(path.join(nested, "src", "proj", "__init__.py"), "n = 2\n");
	writeFileSync(
		pi,
		`#!/bin/sh\n[ "$1" = "--version" ] && { echo 0.0.0; exit 0; }\n[ "$PI_ENSEMBLE_PI_BIN" = "$0" ] || exec "$PI_ENSEMBLE_PI_BIN" "$@"\nIFS= read -r KICKOFF\npython3 -c 'import proj; print(proj.__file__)' > ${JSON.stringify(capture)}\nprintf '%s\\n' '${e2eAgentEndLine("done")}'\nwhile IFS= read -r LINE; do :; done\n`,
	);
	chmodSync(pi, 0o755);
	await withEnv(
		{
			PATH: process.env.PATH,
			PI_ENSEMBLE_PI_BIN: pi,
			PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
			PI_ENSEMBLE_QUIET_STATUS: "1",
			PYTHONPATH: root,
		},
		() =>
			spawnSpecialist(
				{ role: "developer", prompt: "x", cwd: nested },
				{
					workCycleTrust: true,
					sessionRepoRoot: root,
					processGroup: true,
					writeFence: { root, repo: root, scratch: root },
				},
			),
	);
	const imported = readFileSync(capture, "utf8").trim();
	assert.equal(
		imported,
		path.join(root, "proj", "__init__.py"),
		"AC1: a child below the worktree root imports the root project, not the nested project",
	);

	const transcript = path.join(root, "session.jsonl");
	writeFileSync(transcript, "");
	let continuedPath: string | undefined;
	const spawn = ((
		_cmd: string,
		_argv: string[],
		o: { env: Record<string, string> },
	) => {
		continuedPath = o.env.PYTHONPATH;
		throw new Error("not started");
	}) as never;
	await withEnv(
		{
			PATH: process.env.PATH,
			PI_ENSEMBLE_PI_BIN: pi,
			PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
			PYTHONPATH: "caller-lib",
		},
		() =>
			spawnDeveloperContinuationChild(
				{
					transcriptPath: transcript,
					role: "developer",
					cwd: nested,
					writeFence: { root, repo: root, scratch: root },
					boundMs: 5000,
					prompt: "x",
				},
				{ spawn },
			),
	);
	assert.equal(
		continuedPath,
		`${root}:caller-lib`,
		"AC1: a resumed nested child uses the worktree root",
	);
} finally {
	if (madePrompt) rmSync(prompt, { force: true });
	rmSync(root, { recursive: true, force: true });
}

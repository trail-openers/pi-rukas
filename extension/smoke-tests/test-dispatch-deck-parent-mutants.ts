#!/usr/bin/env bun
/**
 * Executed mutant evidence for the parent-link gate and its source canary.
 *
 * Each case copies extension/src and the two artefacts into a temporary
 * extension, removes one named threading decision, and runs the real artefact
 * in a child process. A clean copy is run through the same path first, so a
 * red mutant cannot be confused with a broken fixture or a missing module.
 */

import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSION = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);
const GATE = "test-dispatch-deck-parent.ts";
const CANARY = "test-plan-research-signal-canary.ts";
const ARTEFACTS = [GATE, CANARY] as const;
type Artefact = (typeof ARTEFACTS)[number];

interface Edit {
	file: string;
	from: string;
	to: string;
	count?: number;
}

interface Mutant {
	name: string;
	artefact: Artefact;
	edits: Edit[];
	red: string;
}

const PARENT_COPY =
	"...(opts.parentKey === undefined ? {} : { parentKey: opts.parentKey }),";
const DISPATCH_FORWARD = "    parentKey: opts.parentKey,\n";
const ANGLE_THREAD =
	"...(ctx.parentKey === undefined ? {} : { parentKey: ctx.parentKey }),";
const DRIVER_THREAD = "...(parentKey === undefined ? {} : { parentKey }),";

const MUTANTS: Mutant[] = [
	{
		name: "startEntry copy",
		artefact: GATE,
		edits: [{ file: "dispatch-deck.ts", from: PARENT_COPY, to: "" }],
		red: "records the parent job id",
	},
	{
		name: "dispatchCore forward",
		artefact: GATE,
		edits: [{ file: "dispatch.ts", from: DISPATCH_FORWARD, to: "" }],
		red: "records the parent job id",
	},
	{
		name: "thread-into-child",
		artefact: GATE,
		edits: [
			{ file: "research-angle.ts", from: ANGLE_THREAD, to: "" },
			{ file: "research-driver.ts", from: DRIVER_THREAD, to: "", count: 2 },
		],
		red: "records the parent job id",
	},
	{
		name: "research-tool thread-out",
		artefact: CANARY,
		edits: [
			{ file: "research-tool.ts", from: "            parentKey,\n", to: "" },
		],
		red: "research-tool.ts threads the driver's hooks.jobId as parentKey into the pipeline",
	},
];

function copyExtension(root: string, name: string, edits: Edit[]): string {
	const ext = path.join(root, name);
	mkdirSync(path.join(ext, "smoke-tests"), { recursive: true });
	cpSync(path.join(EXTENSION, "src"), path.join(ext, "src"), {
		recursive: true,
	});
	for (const file of ["package.json", "tsconfig.json"]) {
		cpSync(path.join(EXTENSION, file), path.join(ext, file));
	}
	symlinkSync(
		realpathSync(path.join(EXTENSION, "node_modules")),
		path.join(ext, "node_modules"),
		"dir",
	);
	for (const file of ["test-helpers.ts", GATE, CANARY]) {
		cpSync(
			path.join(EXTENSION, "smoke-tests", file),
			path.join(ext, "smoke-tests", file),
		);
	}
	for (const edit of edits) {
		const file = path.join(ext, "src", edit.file);
		const source = readFileSync(file, "utf8");
		const found = source.split(edit.from).length - 1;
		const expected = edit.count ?? 1;
		if (found !== expected) {
			throw new Error(
				`${name}: ${edit.file} contains ${found} copies of the mutation site; expected ${expected}`,
			);
		}
		writeFileSync(file, source.split(edit.from).join(edit.to));
	}
	return ext;
}

interface Run {
	status: number | null;
	output: string;
}

function runArtefact(ext: string, artefact: Artefact): Run {
	const result = spawnSync(
		process.execPath,
		[path.join(ext, "smoke-tests", artefact)],
		{
			cwd: ext,
			encoding: "utf8",
			timeout: 120_000,
			env: {
				...process.env,
				PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1",
				PI_ENSEMBLE_SPAWN_TIMEOUT_MS: "2000",
			},
		},
	);
	return {
		status: result.status,
		output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`,
	};
}

let exit = 0;
function check(condition: boolean, message: string): void {
	console.log(`${condition ? "✓" : "✗"} ${message}`);
	if (!condition) exit = 1;
}

const root = mkdtempSync(path.join(tmpdir(), "deck-parent-mutants-"));
try {
	const clean = copyExtension(root, "clean", []);
	for (const artefact of ARTEFACTS) {
		const result = runArtefact(clean, artefact);
		check(
			result.status === 0,
			`clean control: ${artefact} passes${result.status === 0 ? "" : ` (status ${result.status})\n${result.output.slice(-1000)}`}`,
		);
	}

	for (const mutant of MUTANTS) {
		const ext = copyExtension(
			root,
			mutant.name.replaceAll(" ", "-"),
			mutant.edits,
		);
		const result = runArtefact(ext, mutant.artefact);
		const reddened = result.status !== 0 && result.output.includes(mutant.red);
		check(
			reddened,
			`${mutant.name}: ${mutant.artefact} reddens on its named mutation (status ${result.status})`,
		);
		if (!reddened) console.error(result.output.slice(-1600));
		else console.log(`  evidence: ${mutant.red}`);
	}
} finally {
	rmSync(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

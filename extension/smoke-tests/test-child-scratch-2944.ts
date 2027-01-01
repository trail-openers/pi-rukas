#!/usr/bin/env bun
/** Per-child scratch allocation, guard access and cleanup (#2944). */

import { CANCEL_PROMPTS_DIR } from "./lib/cancel-prompts.ts";
import assert from "node:assert";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildChildForgeEnv } from "../src/child-forge-env.ts";
import {
	CHILD_SCRATCH_ENV,
	assertChildScratchLocation,
	childScratchDir,
	childScratchEnv,
	removeSpawnTempDir,
} from "../src/child-scratch.ts";
import {
	buildChildEnv,
	buildResumedChildEnv,
	buildSpawnChildEnv,
} from "../src/spawn-child-env.ts";
import { UNISOLATED_CHILD_ENV } from "../src/reviewer-tree.ts";
import {
	buildCwdHint,
	spawnChildProcess,
	writeRolePromptFile,
} from "../src/spawn-support.ts";
import { withEnv } from "./lib/env-scope.ts";
import {
	CHILD_TMP_ENV,
	deletionRootsFrom,
	firstDeletionOutside,
	registerDeletionGuard,
} from "../src/write-fence-deletion.ts";
import {
	firstReviewerWriteOutside,
	registerReviewerWriteGuard,
	reviewerRootsFrom,
} from "../src/write-fence-reviewer.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "child-scratch-2944-"));
const review = path.join(root, "review");
const outside = path.join(root, "outside");
const childTmp = path.join(root, "spawn-a");
const siblingTmp = path.join(root, "spawn-b");
for (const dir of [review, outside, childTmp, siblingTmp])
	mkdirSync(dir, { recursive: true });

const plan = {
	forge: { socketPath: undefined, configDir: undefined, secret: undefined },
	ready: Promise.resolve(),
} as never;

try {
	const scratch = childScratchDir(childTmp);
	const env = childScratchEnv("code-review-specialist", childTmp);
	assert.equal(CHILD_SCRATCH_ENV, "PI_ENSEMBLE_CHILD_SCRATCH");
	assert.equal(env[CHILD_SCRATCH_ENV], scratch);
	assert.ok(existsSync(scratch), "the scratch exists before the child starts");
	assert.equal(statSync(scratch).mode & 0o777, 0o700);
	assert.ok(scratch.startsWith(childTmp + path.sep));
	assert.ok(!scratch.startsWith(review + path.sep));
	assert.doesNotThrow(
		() => assertChildScratchLocation(childTmp, review),
		"a sibling per-spawn root does not overlap the review tree",
	);
	assert.throws(
		() => assertChildScratchLocation(path.join(review, "tmp"), review),
		/overlaps/,
		"a per-spawn root inside the review tree is refused",
	);
	assert.throws(
		() => assertChildScratchLocation(root, review),
		/overlaps/,
		"a per-spawn root containing the review tree is refused",
	);
	assert.throws(
		() =>
			buildSpawnChildEnv(
				{ role: "code-review-specialist" },
				plan,
				{} as never,
				path.join(review, "tmp"),
				review,
			),
		/overlaps/,
		"the production spawn env boundary refuses an overlapping scratch root",
	);
	const originalReview = path.join(root, "original-review");
	const relocatedReview = path.join(root, "relocated-review");
	const otherClone = path.join(root, "other-clone");
	const liveHome = path.join(root, "live-home");
	for (const dir of [originalReview, relocatedReview, otherClone, liveHome])
		mkdirSync(dir, { recursive: true });
	assert.throws(
		() =>
			buildSpawnChildEnv(
				{ role: "code-review-specialist", reviewedCwd: originalReview },
				plan,
				{} as never,
				path.join(originalReview, "tmp"),
				relocatedReview,
			),
		/overlaps/,
		"relocation does not hide the original reviewed clone",
	);
	mkdirSync(path.join(otherClone, ".git"), { recursive: true });
	assert.throws(
		() => assertChildScratchLocation(path.join(otherClone, "tmp"), relocatedReview),
		/overlaps/,
		"an otherwise unnamed clone is protected by its git marker",
	);
	assert.throws(
		() =>
			buildSpawnChildEnv(
				{ role: "code-review-specialist" },
				plan,
				{
					writeFence: {
						root: otherClone,
						repo: otherClone,
						scratch: path.join(otherClone, "scratch"),
					},
				} as never,
				path.join(otherClone, "tmp"),
				relocatedReview,
			),
		/overlaps/,
		"another worktree or clone is a protected scratch boundary",
	);
	await withEnv({ HOME: liveHome }, async () => {
		assert.throws(
			() => assertChildScratchLocation(path.join(liveHome, "tmp"), review),
			/overlaps/,
			"the live HOME, not the startup home snapshot, is protected",
		);
	});
	assert.equal(
		childScratchEnv("developer", childTmp)[CHILD_SCRATCH_ENV],
		scratch,
		"developer and the lean proof reviewer receive the same sanctioned scratch",
	);
	assert.deepEqual(
		childScratchEnv("ops", childTmp),
		{},
		"ops keeps its existing scratch contract",
	);
	const blockedTmp = path.join(root, "blocked-scratch");
	mkdirSync(blockedTmp, { recursive: true });
	writeFileSync(childScratchDir(blockedTmp), "not a directory\n");
	assert.throws(
		() => childScratchEnv("code-review-specialist", blockedTmp),
		/child-scratch: could not create/,
		"an unusable scratch path fails allocation instead of advertising a file",
	);
	assert.equal(
		buildResumedChildEnv("code-review-specialist", childTmp)[CHILD_SCRATCH_ENV],
		undefined,
		"the out-of-spawn resumed path stays excluded",
	);
	assert.equal(
		buildChildForgeEnv(
			{ [CHILD_SCRATCH_ENV]: path.join(root, "ambient") },
			"developer",
			"",
		)[CHILD_SCRATCH_ENV],
		undefined,
		"a child never inherits another dispatch's scratch root",
	);

	const childEnv = buildChildEnv(
		"code-review-specialist",
		plan,
		undefined,
		childTmp,
	);
	assert.equal(childEnv[CHILD_SCRATCH_ENV], scratch);
	assert.ok(
		buildCwdHint(review, childEnv).includes(scratch),
		"the kickoff brief names the scratch",
	);

	const roots = reviewerRootsFrom(
		{ ...childEnv, [CHILD_TMP_ENV]: childTmp },
		review,
	);
	assert.equal(
		firstReviewerWriteOutside(`touch ${scratch}/probe.py`, roots),
		undefined,
	);
	assert.ok(
		firstReviewerWriteOutside(`touch ${outside}/probe.py`, roots) !== undefined,
	);
	const unisolatedRoots = reviewerRootsFrom(
		{ ...childEnv, [CHILD_TMP_ENV]: childTmp, [UNISOLATED_CHILD_ENV]: "1" },
		review,
	);
	assert.equal(
		firstReviewerWriteOutside(`touch ${scratch}/probe.py`, unisolatedRoots),
		undefined,
		"the fail-open arm keeps the sanctioned scratch writable",
	);
	assert.ok(
		firstReviewerWriteOutside(`touch ${review}/probe.py`, unisolatedRoots) !== undefined,
		"the fail-open arm does not reopen the reviewed tree",
	);
	const deletable = deletionRootsFrom(
		{ ...childEnv, [CHILD_TMP_ENV]: childTmp },
		review,
	);
	assert.equal(
		firstDeletionOutside(`rm ${scratch}/probe.py`, deletable),
		undefined,
	);
	assert.ok(firstDeletionOutside(`rm -rf ${outside}`, deletable) !== undefined);
	const probe = path.join(scratch, "probe.py");
	writeFileSync(probe, "probe\n");
	assert.ok(
		existsSync(probe),
		"the reviewer can create a probe in the sanctioned directory",
	);
	rmSync(probe);
	assert.ok(!existsSync(probe), "the reviewer can delete it again");

	type Hook = (event: {
		toolName: string;
		input?: unknown;
	}) => Promise<{ block?: boolean; reason?: string } | undefined>;
	const guardEnv = {
		...childEnv,
		[CHILD_TMP_ENV]: childTmp,
		PI_ENSEMBLE_ROLE: "code-review-specialist",
		PI_ENSEMBLE_WRITE_SCRATCH: path.join(root, "log"),
	};
	mkdirSync(guardEnv.PI_ENSEMBLE_WRITE_SCRATCH, { recursive: true });
	const writeHooks: Hook[] = [];
	registerReviewerWriteGuard(
		{ on: (_event: string, hook: Hook) => void writeHooks.push(hook) } as never,
		{ env: guardEnv, cwd: review },
	);
	const deletionHooks: Hook[] = [];
	registerDeletionGuard(
		{ on: (_event: string, hook: Hook) => void deletionHooks.push(hook) } as never,
		{ env: guardEnv, cwd: review },
	);
	assert.equal(writeHooks.length, 1, "the reviewer write hook is registered");
	assert.equal(deletionHooks.length, 1, "the deletion hook is registered");
	assert.equal(
		await writeHooks[0]({ toolName: "bash", input: { command: `touch ${scratch}/hook` } }),
		undefined,
		"the registered write guard allows the sanctioned scratch",
	);
	assert.equal(
		(
			await writeHooks[0]({
				toolName: "bash",
				input: { command: `touch ${outside}/hook` },
			})
		)?.block,
		true,
		"the registered write guard refuses an outside path",
	);
	assert.equal(
		await deletionHooks[0]({ toolName: "bash", input: { command: `rm ${scratch}/hook` } }),
		undefined,
		"the registered deletion guard allows the sanctioned scratch",
	);
	assert.equal(
		(
			await deletionHooks[0]({ toolName: "bash", input: { command: `rm -rf ${outside}` } })
		)?.block,
		true,
		"the registered deletion guard still refuses an outside path",
	);

	const otherScratch = childScratchEnv("adversarial-developer", siblingTmp)[
		CHILD_SCRATCH_ENV
	];
	assert.ok(
		otherScratch !== undefined && otherScratch !== scratch,
		"concurrent spawns are private",
	);
	assert.ok(
		otherScratch !== undefined &&
			firstDeletionOutside(`rm -rf ${otherScratch}`, deletable) !== undefined,
		"a sibling spawn's scratch is still outside the deletion roots",
	);
	await removeSpawnTempDir(siblingTmp, "adversarial-developer");
	assert.ok(
		existsSync(scratch),
		"one spawn does not remove its sibling's scratch",
	);

	// Two real per-spawn allocations at once: each scratch belongs to its own
	// spawn, and removing one cannot remove the other's probe.
	const [spawnA, spawnB] = await Promise.all([
		writeRolePromptFile("code-review-specialist", "a"),
		writeRolePromptFile("adversarial-developer", "b"),
	]);
	const scratchA = childScratchEnv("code-review-specialist", spawnA.tmpDir)[
		CHILD_SCRATCH_ENV
	];
	const scratchB = childScratchEnv("adversarial-developer", spawnB.tmpDir)[
		CHILD_SCRATCH_ENV
	];
	assert.ok(scratchA && scratchB && scratchA !== scratchB, "concurrent spawns get distinct dirs");
	const probeB = path.join(scratchB, "probe");
	writeFileSync(probeB, "keep\n");
	await removeSpawnTempDir(spawnA.tmpDir, "code-review-specialist");
	assert.ok(!existsSync(spawnA.tmpDir), "the first spawn is cleaned");
	assert.ok(existsSync(probeB), "the second spawn's scratch survives cross-cleanup");
	await removeSpawnTempDir(spawnB.tmpDir, "adversarial-developer");
	assert.ok(!existsSync(spawnB.tmpDir), "the second spawn is cleaned by its own finally");

	const throwTmp = path.join(root, "spawn-throw");
	mkdirSync(throwTmp);
	let teardown = false;
	await assert.rejects(
		spawnChildProcess("\0", [], throwTmp, "code-review-specialist", {
			stdio: ["pipe", "pipe", "pipe"],
			onThrow: () => {
				teardown = true;
			},
		}),
	);
	assert.ok(teardown, "a spawn throw runs the permission teardown callback");
	assert.ok(
		!existsSync(throwTmp),
		"a spawn throw removes the per-spawn scratch tree",
	);

	// A failure after the prompt directory is allocated but before a child exists
	// must take the same cleanup path. Use a file as PI_AGENT_DIR so transcript
	// mkdir fails before the permission broker is started (and cannot hang the
	// regression test on the old, setup-leaking implementation).
	const setupRoot = path.join(root, "setup-failure");
	const setupSlots = path.join(setupRoot, "slots");
	mkdirSync(setupSlots, { recursive: true });
	const agentFile = path.join(setupRoot, "agent-file");
	writeFileSync(agentFile, "not a directory\n");
	const marker = `setup-failure-${Math.random()}`;
	writeFileSync(path.join(CANCEL_PROMPTS_DIR, "code-review-specialist.md"), marker);
	await withEnv(
		{
			PI_AGENT_DIR: agentFile,
			PI_ENSEMBLE_HOST_SPAWN_DIR: setupSlots,
			PI_ENSEMBLE_REVIEWER_ISOLATION: "0",
		},
		async () => {
			const { spawnSpecialist } = await import("../src/spawn.ts");
			await assert.rejects(
				spawnSpecialist(
					{ role: "code-review-specialist", prompt: "review", cwd: review },
					{},
				),
			);
		},
	);
	const leaked = readdirSync(os.tmpdir()).flatMap((name) => {
		if (!name.startsWith("pi-rukas-") || name.startsWith("pi-rukas-spawn-slots-"))
			return [];
		try {
			const prompt = path.join(os.tmpdir(), name, "code-review-specialist.md");
			return readFileSync(prompt, "utf8") === marker ? [name] : [];
		} catch {
			return [];
		}
	});
	assert.deepEqual(leaked, [], "a setup crash removes the per-spawn scratch tree");

	const warnings: string[] = [];
	const originalWrite = process.stderr.write;
	process.stderr.write = ((chunk: string | Uint8Array) => {
		warnings.push(String(chunk));
		return true;
	}) as typeof process.stderr.write;
	try {
		await removeSpawnTempDir(childTmp, "code-review-specialist", async () => {
			throw new Error("injected removal failure");
		});
	} finally {
		process.stderr.write = originalWrite;
	}
	const warning = warnings.join("");
	assert.ok(
		warning.includes(scratch),
		"a cleanup failure names the scratch path",
	);
	assert.ok(
		warning.includes("injected removal failure"),
		"a cleanup failure names its cause",
	);

	await removeSpawnTempDir(childTmp, "code-review-specialist");
	assert.ok(
		!existsSync(childTmp),
		"the spawn finally removes the scratch with its per-spawn dir",
	);

	const doc = await Bun.file(
		path.resolve(import.meta.dirname, "..", "..", "docs/troubleshooting.md"),
	).text();
	for (const needle of [
		"classic and lean",
		"explore",
		"code-review-specialist",
		"adversarial-developer",
		"developer children",
		"lean direct proof reviewer",
		"ops",
		"developer continuation",
		"refused before the child starts",
		"tmp/issue-<N>",
		"test temp helpers",
	]) {
		assert.ok(doc.includes(needle), `troubleshooting scope names ${needle}`);
	}
	console.log("child scratch (#2944): all groups passed");
} finally {
	rmSync(root, { recursive: true, force: true });
}

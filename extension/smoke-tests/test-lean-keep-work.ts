#!/usr/bin/env bun
/** Real-git recovery checks for a cut finisher's saved work. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	closeVisit,
	lostWork,
	openVisit,
	restoreWork,
	saveInterrupted,
	saveWork,
} from "../src/lean/keep-work.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec, onGitEnv, spawnGit } from "./lib/lean-direct-git.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();
const exec = ((cmd: string, opts?: Parameters<ExecFn>[1]) =>
	gitExec(cmd, opts ?? {})) as ExecFn;

function put(root: string, rel: string, text: string): void {
	const target = path.join(root, rel);
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, text);
}

await withEnv(onGitEnv(), async () => {
	const stray = await runDirectCase({
		turns: [
			{
				writes: {
					"src/a.ts": "export const a = 2;\n",
					"coverage.xml": "first\n",
				},
			},
			{
				git: [
					["stash", "-u"],
					["config", "--file", "coverage.xml", "a.b", "c"],
				],
				dies: {},
			},
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/a.ts": "export const a = 1;\n" },
	});
	try {
		assert(
			spawnGit(stray.repoRoot, "show", `${stray.head}:src/a.ts`) ===
				"export const a = 2;",
			"a recreated stray does not hide the first child's source change",
		);
	} finally {
		stray.repository.dispose();
	}

	const further = await runDirectCase({
		turns: [
			{ writes: { "src/a.ts": "export const a = 2;\n" } },
			{
				writes: { "src/a.ts": "export const a = 3;\n" },
				git: [["stash", "-u"]],
				dies: {},
			},
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/a.ts": "export const a = 1;\n" },
	});
	try {
		assert(
			spawnGit(further.repoRoot, "show", `${further.head}:src/a.ts`) ===
				"export const a = 3;",
			"a further edit held by the finisher's stash is not rolled back",
		);
	} finally {
		further.repository.dispose();
	}

	const currentFurther = await runDirectCase({
		turns: [
			{ writes: { "src/a.ts": "export const a = 2;\n" } },
			{ writes: { "src/a.ts": "export const a = 3;\n" }, dies: {} },
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/a.ts": "export const a = 1;\n" },
	});
	try {
		assert(
			spawnGit(
				currentFurther.repoRoot,
				"show",
				`${currentFurther.head}:src/a.ts`,
			) === "export const a = 3;",
			"an ordinary further edit is not rolled back",
		);
	} finally {
		currentFurther.repository.dispose();
	}

	const newFile = await runDirectCase({
		turns: [
			{
				writes: {
					"src/a.ts": "export const a = 2;\n",
					"src/new.ts": "first\n",
				},
			},
			{
				git: [
					["stash", "-u"],
					["config", "--file", "src/new.ts", "a.b", "c"],
				],
				dies: {},
			},
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/a.ts": "export const a = 1;\n" },
	});
	try {
		assert(
			spawnGit(newFile.repoRoot, "show", `${newFile.head}:src/a.ts`) ===
				"export const a = 2;" &&
				spawnGit(
					newFile.repoRoot,
					"show",
					`${newFile.head}:src/new.ts`,
				).includes("b = c"),
			"recovery keeps both a missing tracked edit and a further edit to a new saved file",
		);
	} finally {
		newFile.repository.dispose();
	}

	const repeatedStash = await runDirectCase({
		turns: [
			{
				writes: {
					"src/new.ts": "first\n",
					"src/other.ts": "export const other = 2;\n",
				},
			},
			{
				git: [
					["stash", "-u"],
					["config", "--file", "src/new.ts", "a.b", "c"],
					["stash", "-u"],
				],
				dies: {},
			},
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/other.ts": "export const other = 1;\n" },
	});
	try {
		assert(
			spawnGit(
				repeatedStash.repoRoot,
				"show",
				`${repeatedStash.head}:src/new.ts`,
			).includes("b = c") &&
				spawnGit(
					repeatedStash.repoRoot,
					"show",
					`${repeatedStash.head}:src/other.ts`,
				) === "export const other = 2;",
			"an earlier stash is not discarded by a later stash",
		);
	} finally {
		repeatedStash.repository.dispose();
	}

	const deletion = await runDirectCase({
		turns: [
			{
				writes: {
					"src/a.ts": "export const a = 2;\n",
					"src/new.ts": "first\n",
					"src/other.ts": "export const other = 2;\n",
				},
			},
			{
				git: [
					["stash", "-u"],
					["rm", "-q", "src/a.ts"],
				],
				writes: { "src/new.ts": "finisher\n" },
				dies: {},
			},
		],
		directFirst: true,
		freshPr: true,
		baseFiles: {
			"src/a.ts": "export const a = 1;\n",
			"src/other.ts": "export const other = 1;\n",
		},
	});
	try {
		assert(
			spawnGit(
				deletion.repoRoot,
				"ls-tree",
				"--name-only",
				deletion.head,
				"src/a.ts",
			) === "" &&
				spawnGit(deletion.repoRoot, "show", `${deletion.head}:src/other.ts`) ===
					"export const other = 2;" &&
				spawnGit(deletion.repoRoot, "show", `${deletion.head}:src/new.ts`) ===
					"finisher",
			"recovery preserves a finisher deletion beside restored and further edits",
		);
	} finally {
		deletion.repository.dispose();
	}

	const reverted = await runDirectCase({
		turns: [
			{ writes: { "src/a.ts": "export const a = 2;\n" } },
			{ writes: { "src/a.ts": "export const a = 1;\n" }, dies: {} },
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/a.ts": "export const a = 1;\n" },
	});
	try {
		const direct = reverted.result.run.steps.find(
			(step) => step.state === "direct",
		);
		assert(
			direct?.outcome?.kind === "fell-through" &&
				spawnGit(reverted.repoRoot, "show", `${reverted.head}:src/a.ts`) ===
					"export const a = 1;",
			"an empty preserved recovery is not rolled back by the empty-fold fallback",
		);
	} finally {
		reverted.repository.dispose();
	}

	const finishedRevert = await runDirectCase({
		turns: [
			{ writes: { "src/a.ts": "export const a = 2;\n" } },
			{ writes: { "src/a.ts": "export const a = 1;\n" } },
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/a.ts": "export const a = 1;\n" },
	});
	try {
		assert(
			spawnGit(
				finishedRevert.repoRoot,
				"show",
				`${finishedRevert.head}:src/a.ts`,
			) === "export const a = 2;",
			"a finished finisher's empty fold still restores the saved work",
		);
	} finally {
		finishedRevert.repository.dispose();
	}

	const stashedRevert = await runDirectCase({
		turns: [
			{ writes: { "src/a.ts": "export const a = 2;\n" } },
			{
				writes: { "src/a.ts": "export const a = 1;\n" },
				git: [["stash", "-u"]],
				dies: {},
			},
		],
		directFirst: true,
		freshPr: true,
		baseFiles: { "src/a.ts": "export const a = 1;\n" },
	});
	try {
		const direct = stashedRevert.result.run.steps.find(
			(step) => step.state === "direct",
		);
		assert(
			direct?.outcome?.kind === "fell-through" &&
				spawnGit(
					stashedRevert.repoRoot,
					"show",
					`${stashedRevert.head}:src/a.ts`,
				) === "export const a = 1;",
			"a stashed base-state revert is preserved rather than restored over",
		);
	} finally {
		stashedRevert.repository.dispose();
	}

	const baseFiles = {
		"src/a.ts": "export const a = 1;\n",
		"src/other.ts": "export const other = 1;\n",
	};
	const moved = await runDirectCase({
		turns: [
			{
				writes: {
					"src/a.ts": "export const a = 2;\n",
					"src/other.ts": "export const other = 2;\n",
				},
			},
			{
				writes: {
					"src/a.ts": "export const a = 1;\n",
					"src/new.ts": "export const a = 2;\n",
				},
				dies: {},
			},
		],
		directFirst: true,
		freshPr: true,
		baseFiles,
	});
	try {
		const at = (file: string) =>
			spawnGit(moved.repoRoot, "show", `${moved.head}:${file}`);
		assert(
			at("src/new.ts") === "export const a = 2;" &&
				at("src/a.ts") === "export const a = 1;" &&
				at("src/other.ts") === "export const other = 2;",
			"a change that a cut finisher moved to a new file survives when nothing was stashed",
		);
	} finally {
		moved.repository.dispose();
	}

	// The same move after a stash, which took the other saved file with it: both come out, whether the
	// moved file was in the base or the first child had made it.
	for (const inBase of [true, false]) {
		const repository = originRepo({
			withOrigin: false,
			files: {
				"src/b.ts": "base\n",
				...(inBase ? { "src/a.ts": "base\n" } : {}),
			},
		});
		const root = repository.repoRoot;
		const base = spawnGit(root, "rev-parse", "HEAD");
		const issue = inBase ? 9126 : 9129;
		try {
			await openVisit(exec, root, issue, base);
			put(root, "src/a.ts", "saved a\n");
			put(root, "src/b.ts", "saved b\n");
			await saveWork(exec, root, issue, base);
			spawnGit(root, "stash", "-u");
			rmSync(path.join(root, "src/a.ts"), { force: true });
			put(root, "src/a2.ts", "saved a\n");
			put(root, "src/stray.xml", "<report/>\n");
			const back =
				(await lostWork(exec, root, issue, base)) &&
				(await restoreWork(exec, root, issue, base, `lean/m-${issue}`, true));
			const files = spawnGit(root, "ls-files", "src").split("\n");
			assert(
				back &&
					files.includes("src/a2.ts") &&
					!files.includes("src/stray.xml") &&
					files.includes("src/a.ts") === !inBase &&
					spawnGit(root, "show", ":src/b.ts") === "saved b",
				`a file moved after a stash is kept beside the work the stash took, a stray is not (${files.join(" ")})`,
			);
		} finally {
			repository.dispose();
		}
	}

	// A stash made before the last save is older than it, by either way of saving.
	for (const lost of [false, true]) {
		const repository = originRepo({
			withOrigin: false,
			files: { "src/a.ts": "base\n", "src/b.ts": "base\n" },
		});
		const root = repository.repoRoot;
		const base = spawnGit(root, "rev-parse", "HEAD");
		const issue = lost ? 9127 : 9128;
		try {
			await openVisit(exec, root, issue, base);
			put(root, "src/a.ts", "saved\n");
			if (lost) put(root, "src/b.ts", "saved b\n");
			await saveWork(exec, root, issue, base);
			put(root, "src/a.ts", "stashed\n");
			spawnGit(root, "stash", "-u");
			put(root, "src/a.ts", "current\n");
			assert(
				(await lostWork(exec, root, issue, base)) === lost,
				`the other saved file is ${lost ? "" : "not "}missing`,
			);
			await saveInterrupted(exec, root, issue, base);
			spawnGit(root, "reset", "--hard", base);
			put(root, "finisher.txt", "x\n");
			spawnGit(root, "stash", "-u");
			await restoreWork(exec, root, issue, base, `lean/older-${issue}`, true);
			assert(
				spawnGit(root, "show", ":src/a.ts") === "current",
				"an older stash does not roll back what was saved after it",
			);
		} finally {
			repository.dispose();
		}
	}

	for (const further of [false, true]) {
		const repository = originRepo({
			withOrigin: false,
			files: { "src/a.ts": "base\n" },
		});
		const root = repository.repoRoot;
		const base = spawnGit(root, "rev-parse", "HEAD");
		const issue = further ? 9125 : 9124;
		try {
			await openVisit(exec, root, issue, base);
			put(root, "src/a.ts", "saved\n");
			if (!further) put(root, "coverage.xml", "first\n");
			await saveWork(exec, root, issue, base);
			if (further) put(root, "src/a.ts", "further\n");
			spawnGit(root, "stash", "-u");
			if (!further) put(root, "coverage.xml", "recreated\n");
			assert(
				(await lostWork(exec, root, issue, base)) === true,
				"the recreated stray is not mistaken for survival of every saved path",
			);
			await saveInterrupted(exec, root, issue, base);
			spawnGit(root, "reset", "--hard", base);
			spawnGit(root, "clean", "-fdq");
			assert(
				await restoreWork(
					exec,
					root,
					issue,
					base,
					`lean/reentry-${String(issue)}`,
				),
				"the interrupted saved visit is restored",
			);
			assert(
				spawnGit(root, "show", ":src/a.ts") === (further ? "further" : "saved"),
				further
					? "re-entry keeps a further finisher edit held in the stash"
					: "re-entry restores the source when a recreated stray is present",
			);
		} finally {
			repository.dispose();
		}
	}

	const repo = originRepo({
		withOrigin: false,
		files: { "src/a.ts": "base\n", "src/other.ts": "base\n" },
	});
	const root = repo.repoRoot;
	const base = spawnGit(root, "rev-parse", "HEAD");
	const issue = 9123;
	try {
		await openVisit(exec, root, issue, base);
		put(root, "src/a.ts", "old\n");
		await saveWork(exec, root, issue, base);
		spawnGit(root, "stash", "-u");
		await closeVisit(exec, root, issue);
		spawnGit(root, "reset", "--hard", base);
		spawnGit(root, "clean", "-fdq");

		await openVisit(exec, root, issue, base);
		put(root, "src/a.ts", "new\n");
		put(root, "src/other.ts", "new other\n");
		await saveWork(exec, root, issue, base);
		spawnGit(root, "reset", "--hard", base);
		put(root, "stray.txt", "stray\n");
		spawnGit(root, "stash", "-u");
		await restoreWork(exec, root, issue, base, "lean/stale", true);
		assert(
			spawnGit(root, "show", ":src/a.ts") === "new" &&
				spawnGit(root, "show", ":src/other.ts") === "new other",
			"an earlier visit's stash is not overlaid on the current saved work",
		);
	} finally {
		repo.dispose();
	}
});

console.log(failures() === 0 ? "✓ test-lean-keep-work" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);

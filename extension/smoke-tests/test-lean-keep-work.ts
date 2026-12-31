#!/usr/bin/env bun
/** Real-git checks for recovering saved work without discarding a cut finisher's edits. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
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
const exec = ((cmd: string, opts?: Parameters<ExecFn>[1]) => gitExec(cmd, opts ?? {})) as ExecFn;

function put(root: string, rel: string, text: string): void {
  const target = path.join(root, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

async function saved(
  issue: number,
  writes: Record<string, string>,
): Promise<{ root: string; base: string; dispose: () => void }> {
  const repo = originRepo({
    withOrigin: false,
    files: { "src/a.ts": "export const a = 1;\n", "src/other.ts": "export const other = 1;\n" },
  });
  const root = repo.repoRoot;
  const base = spawnGit(root, "rev-parse", "HEAD");
  for (const [rel, text] of Object.entries(writes)) put(root, rel, text);
  await openVisit(exec, root, issue, base);
  await saveWork(exec, root, issue, base);
  return { root, base, dispose: () => repo.dispose() };
}

{
  const issue = 3123;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "coverage.xml": "first\n",
  });
  try {
    spawnGit(root, "stash", "-u");
    put(root, "coverage.xml", "finisher\n");
    assert(
      await lostWork(exec, root, issue, base),
      "a recreated stray does not hide missing source",
    );
    assert(
      await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true),
      "the saved tree is restored",
    );
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 2;",
      "the first child's source change returns",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3124;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/new.ts": "export const added = 1;\n",
  });
  try {
    spawnGit(root, "stash", "-u");
    put(root, "src/new.ts", "export const added = 2;\n");
    assert(await lostWork(exec, root, issue, base), "another saved path is missing");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 2;",
      "the missing tracked edit returns",
    );
    assert(
      spawnGit(root, "show", ":src/new.ts") === "export const added = 2;",
      "the finisher's further edit to a new saved file is kept",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3125;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/new.ts": "export const added = 1;\n",
    "src/other.ts": "export const other = 2;\n",
  });
  try {
    spawnGit(root, "stash", "-u");
    spawnGit(root, "rm", "-q", "src/a.ts");
    put(root, "src/new.ts", "export const added = 2;\n");
    assert(await lostWork(exec, root, issue, base), "a missing saved path is lost");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(spawnGit(root, "ls-files", "src/a.ts") === "", "the finisher's deletion is kept");
    assert(
      spawnGit(root, "show", ":src/other.ts") === "export const other = 2;",
      "the other missing edit returns",
    );
    assert(
      spawnGit(root, "show", ":src/new.ts") === "export const added = 2;",
      "the further edit beside the deletion is kept",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3126;
  const { root, base, dispose } = await saved(issue, { "src/a.ts": "export const a = 2;\n" });
  try {
    spawnGit(root, "stash", "-u");
    put(root, "coverage.xml", "finisher\n");
    assert(await lostWork(exec, root, issue, base), "the source is missing");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 2;",
      "the source returns without an unrelated stray",
    );
    assert(!existsSync(path.join(root, "coverage.xml")), "the unrelated stray is not restored");
  } finally {
    dispose();
  }
}

{
  const issue = 3127;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/new.ts": "export const added = 1;\n",
  });
  try {
    spawnGit(root, "stash", "-u");
    put(root, "src/new.ts", "export const added = 2;\n");
    assert(await lostWork(exec, root, issue, base), "re-entry sees a missing saved path");
    await saveInterrupted(exec, root, issue, base);
    spawnGit(root, "reset", "--hard", base);
    spawnGit(root, "clean", "-fdq");
    assert(
      await restoreWork(exec, root, issue, base, `lean/issue-${issue}`),
      "re-entry restores the merged saved tree",
    );
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 2;",
      "the missing path returns after re-entry",
    );
    assert(
      spawnGit(root, "show", ":src/new.ts") === "export const added = 2;",
      "the further edit survives the re-entry reset",
    );
    await closeVisit(exec, root, issue);
    assert(
      spawnGit(root, "for-each-ref", `refs/pi-rukas/lean-keep/lean-${issue}`) === "",
      "the visit closes and drops its saved ref",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3128;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/other.ts": "export const other = 2;\n",
  });
  try {
    // Revert one saved tracked file before the stash; the other saved edit is still in the stash.
    put(root, "src/a.ts", "export const a = 1;\n");
    spawnGit(root, "stash", "-u");
    assert(await lostWork(exec, root, issue, base), "the other saved edit is missing");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 1;",
      "the finisher's base-state revert is kept",
    );
    assert(
      spawnGit(root, "show", ":src/other.ts") === "export const other = 2;",
      "the stashed edit beside the revert returns",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3129;
  const { root, base, dispose } = await saved(issue, { "src/a.ts": "export const a = 2;\n" });
  try {
    // The finisher's further edit is in the stash, not in the reset working tree.
    put(root, "src/a.ts", "export const a = 3;\n");
    spawnGit(root, "stash", "-u");
    assert(await lostWork(exec, root, issue, base), "the stash reset the only saved file");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 3;",
      "the further edit held by the stash is kept",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3130;
  const { root, base, dispose } = await saved(issue, {
    "src/a.ts": "export const a = 2;\n",
    "src/other.ts": "export const other = 2;\n",
  });
  try {
    // One saved path is deliberately back at base; the other remains a current edit.
    put(root, "src/a.ts", "export const a = 1;\n");
    assert(await lostWork(exec, root, issue, base), "the reverted path makes work lost");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 1;",
      "a no-stash base-state revert is kept beside another edit",
    );
    assert(
      spawnGit(root, "show", ":src/other.ts") === "export const other = 2;",
      "the other saved edit survives the revert",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3131;
  const { root, base, dispose } = await saved(issue, { "src/a.ts": "export const a = 2;\n" });
  try {
    put(root, "src/a.ts", "export const a = 1;\n");
    assert(await lostWork(exec, root, issue, base), "the only saved path was reverted");
    await restoreWork(exec, root, issue, base, `lean/issue-${issue}`, true);
    assert(
      spawnGit(root, "show", ":src/a.ts") === "export const a = 1;",
      "a no-stash revert is kept when it is the only saved path",
    );
  } finally {
    dispose();
  }
}

{
  const issue = 3132;
  const { root, base, dispose } = await saved(issue, { "src/a.ts": "export const a = 2;\n" });
  try {
    put(root, "src/a.ts", "export const a = 3;\n");
    spawnGit(root, "stash", "-u");
    const failedProbe: ExecFn = (cmd, opts) => {
      const argv = opts?.argv;
      if (cmd === "git" && argv?.includes("rev-parse") && argv.at(-1) === "refs/stash")
        return Promise.reject(Object.assign(new Error("stash probe failed"), { code: 128 }));
      return exec(cmd, opts);
    };
    let refused = false;
    try {
      await restoreWork(failedProbe, root, issue, base, `lean/issue-${issue}`, true);
    } catch {
      refused = true;
    }
    assert(refused, "an unreadable stash probe refuses recovery instead of discarding its edit");
    assert(
      spawnGit(root, "show", "refs/stash:src/a.ts") === "export const a = 3;",
      "the further edit remains in the stash after the refused recovery",
    );
  } finally {
    dispose();
  }
}

await withEnv(onGitEnv(), async () => {
  const stray = await runDirectCase({
    turns: [
      {
        writes: {
          "src/a.ts": "export const a = 2;\n",
          "src/keep.ts": "export const keep = 1;\n",
          "coverage.xml": "stray\n",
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
      spawnGit(stray.repoRoot, "show", `${stray.head}:src/a.ts`) === "export const a = 2;" &&
        spawnGit(stray.repoRoot, "show", `${stray.head}:src/keep.ts`) === "export const keep = 1;",
      "the direct fold ships tracked and new source hidden by a recreated stray",
    );
  } finally {
    stray.repository.dispose();
  }

  const further = await runDirectCase({
    turns: [
      { writes: { "src/new.ts": "first\n" } },
      {
        git: [
          ["stash", "-u"],
          ["config", "--file", "src/new.ts", "finisher.edit", "yes"],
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
      spawnGit(further.repoRoot, "show", `${further.head}:src/new.ts`).includes("finisher"),
      "the direct fold keeps the finisher's further edit",
    );
  } finally {
    further.repository.dispose();
  }

  const beforeStash = await runDirectCase({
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
      spawnGit(beforeStash.repoRoot, "show", `${beforeStash.head}:src/a.ts`) ===
        "export const a = 3;",
      "the direct fold keeps a further edit held by the stash",
    );
  } finally {
    beforeStash.repository.dispose();
  }

  const noStashRevert = await runDirectCase({
    turns: [
      {
        writes: {
          "src/a.ts": "export const a = 2;\n",
          "src/other.ts": "export const other = 2;\n",
        },
      },
      { writes: { "src/a.ts": "export const a = 1;\n" }, dies: {} },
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
      spawnGit(noStashRevert.repoRoot, "show", `${noStashRevert.head}:src/a.ts`) ===
        "export const a = 1;" &&
        spawnGit(noStashRevert.repoRoot, "show", `${noStashRevert.head}:src/other.ts`) ===
          "export const other = 2;",
      "the direct fold keeps a no-stash revert beside another saved edit",
    );
  } finally {
    noStashRevert.repository.dispose();
  }
});

console.log(failures() === 0 ? "✓ test-lean-keep-work" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);

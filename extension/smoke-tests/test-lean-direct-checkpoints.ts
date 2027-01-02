#!/usr/bin/env bun
/** Checkpoint commits survive handover, mutant restore, and the single driver fold. */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { normaliseDirectBuild } from "../src/lean-direct-fold.ts";
import { ensureSpecifyWorktreeWithProvision, specifyBranch } from "../src/lean/specify-tree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { shipped, visit } from "./lib/lean-direct-children-harness.ts";
import { onGitEnv, spawnGit } from "./lib/lean-direct-git.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";

const issue = 2927;
const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
try {
  await withEnv(onGitEnv(), async () => {
    const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
    const branch = specifyBranch("", issue);
    const { wt } = await ensureSpecifyWorktreeWithProvision(execp, {
      repoRoot: repo.repoRoot,
      issue,
      fromRef: base,
      branch,
      allowAheadOfBase: true,
    });
    const put = (rel: string, text: string): void => {
      const target = path.join(wt, rel);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    };
    put("src/one.ts", "export const one = 1;\n");
    spawnGit(wt, "add", "-A");
    spawnGit(wt, "commit", "-q", "-m", "wip: checkpoint");
    put("src/two.ts", "export const two = 2;\n");
    spawnGit(wt, "add", "-A");
    spawnGit(wt, "commit", "-q", "-m", "wip: checkpoint");
    const finalTree = spawnGit(wt, "write-tree");

    const report = await normaliseDirectBuild({
      exec: execp,
      wt,
      repoRoot: repo.repoRoot,
      branch,
      headBefore: base,
      attempt: 1,
      issue,
      verify: {},
    });
    const head = spawnGit(wt, "rev-parse", "HEAD");
    assert.equal(spawnGit(wt, "rev-list", "--count", `${base}..${head}`), "1");
    assert.equal(spawnGit(wt, "write-tree"), finalTree);
    assert.deepEqual(new Set(report.files), new Set(["src/one.ts", "src/two.ts"]));
    assert(!spawnGit(wt, "log", "--format=%s", `${base}..${head}`).includes("wip: checkpoint"));
    console.log("✓ two checkpoints become one commit with the child's final tree");
  });
} finally {
  repo.dispose();
}

await withEnv(onGitEnv(), async () => {
  {
    const checkpointRepo = originRepo({ files: { "src/a.ts": "base\n" } });
    try {
      const base = spawnGit(checkpointRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(checkpointRepo.repoRoot, base, {
        first: { writes: { "src/a.ts": "checkpoint\n" }, commits: true },
        finisher: { writes: { "src/a.ts": "mutant\n" }, restoreFromHead: "src/a.ts" },
      });
      assert.equal(result.finisherRestored?.bytes, "checkpoint\n");
      assert.equal(result.kind, "delivered");
      assert.equal(
        spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/a.ts`),
        "checkpoint",
      );
      console.log("✓ a mutant restore cannot erase the checkpoint before the driver folds");
    } finally {
      checkpointRepo.dispose();
    }
  }

  {
    const checkpointRepo = originRepo({ files: { "src/a.ts": "base\n" } });
    try {
      const base = spawnGit(checkpointRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(checkpointRepo.repoRoot, base, {
        first: { writes: { "src/a.ts": "checkpoint\n" }, commits: true },
        finisher: {
          writes: { "src/a.ts": "finisher\n" },
          git: [["stash", "push", "-m", "finisher edit"]],
        },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(
        spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/a.ts`),
        "finisher",
      );
      console.log("✓ a successful finisher stash is recovered into the driver fold");
    } finally {
      checkpointRepo.dispose();
    }
  }

  {
    const checkpointRepo = originRepo({ files: { "src/a.ts": "base\n" } });
    try {
      const base = spawnGit(checkpointRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(checkpointRepo.repoRoot, base, {
        first: { writes: { "src/a.ts": "first child\n" } },
        finisher: {
          writes: { "src/a.ts": "finisher\n" },
          git: [
            ["stash", "push", "-m", "finisher edit"],
            ["config", "--file", "src/after.txt", "a.b", "c"],
          ],
        },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(
        spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/a.ts`),
        "finisher",
      );
      assert(
        spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/after.txt`).includes("b = c"),
      );
      console.log("✓ uncommitted checkpoints and post-stash edits both survive recovery");
    } finally {
      checkpointRepo.dispose();
    }
  }

  {
    const checkpointRepo = originRepo({ files: { "src/a.ts": "base\n" } });
    try {
      const base = spawnGit(checkpointRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(checkpointRepo.repoRoot, base, {
        first: {
          writes: { "src/one.ts": "export const one = 1;\n" },
          commits: true,
          git: [["commit", "-q", "--allow-empty", "-m", "wip: checkpoint 2"]],
        },
        finisher: { writes: { "src/two.ts": "export const two = 2;\n" } },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(
        spawnGit(checkpointRepo.repoRoot, "rev-list", "--count", `${base}..${result.head}`),
        "1",
      );
      const files = shipped(checkpointRepo.repoRoot, result.head);
      assert(files.includes("src/one.ts") && files.includes("src/two.ts"));
      console.log("✓ two checkpoints and a finisher edit become one driver commit");
    } finally {
      checkpointRepo.dispose();
    }
  }
});

await withEnv(onGitEnv(), async () => {
  const checkpointRepo = originRepo({ files: { "src/a.ts": "base\n" } });
  try {
    const base = spawnGit(checkpointRepo.repoRoot, "rev-parse", "HEAD");
    const result = await visit(checkpointRepo.repoRoot, base, {
      first: {
        writes: { "src/a.ts": "checkpoint\n" },
        commits: true,
        git: [["config", "--file", "src/b.ts", "a.b", "c"]],
      },
      finisher: {
        writes: {},
        git: [
          ["reset", "--hard", base],
          ["clean", "-fd"],
          ["config", "--file", "src/c.ts", "a.b", "c"],
        ],
      },
    });
    assert.equal(result.kind, "delivered");
    assert.equal(
      spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/a.ts`),
      "checkpoint",
    );
    assert(spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/b.ts`).includes("b = c"));
    assert(spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/c.ts`).includes("b = c"));
    console.log("✓ a checkpoint survives a finisher reset followed by new work");
  } finally {
    checkpointRepo.dispose();
  }

  {
    const checkpointRepo = originRepo({ files: { "src/a.ts": "base\n" } });
    try {
      const base = spawnGit(checkpointRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(checkpointRepo.repoRoot, base, {
        first: {
          writes: { "src/a.ts": "first\n", "src/keep.ts": "keep\n" },
          commits: true,
        },
        finisher: {
          writes: { "src/a.ts": "stashed\n" },
          git: [
            ["stash", "push", "-m", "finisher edit"],
            ["checkout", base, "--", "src/a.ts"],
            ["add", "-A"],
            ["commit", "-q", "-m", "newer concern that restores base bytes"],
          ],
        },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/a.ts`), "base");
      assert.equal(spawnGit(checkpointRepo.repoRoot, "show", `${result.head}:src/keep.ts`), "keep");
      console.log("✓ a newer post-stash checkpoint is not overwritten by the stash");
    } finally {
      checkpointRepo.dispose();
    }
  }

  {
    const committedPartialRepo = originRepo({
      files: { "src/a.ts": "base a\n", "src/b.ts": "base b\n" },
    });
    try {
      const base = spawnGit(committedPartialRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(committedPartialRepo.repoRoot, base, {
        first: {
          writes: { "src/a.ts": "first a\n", "src/b.ts": "first b\n" },
          commits: true,
        },
        finisher: { writes: { "src/a.ts": "base a\n", "src/new.ts": "new\n" } },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(
        spawnGit(committedPartialRepo.repoRoot, "show", `${result.head}:src/a.ts`),
        "first a",
      );
      assert.equal(
        spawnGit(committedPartialRepo.repoRoot, "show", `${result.head}:src/b.ts`),
        "first b",
      );
      assert.equal(
        spawnGit(committedPartialRepo.repoRoot, "show", `${result.head}:src/new.ts`),
        "new",
      );
      console.log("✓ a partial revert cannot overwrite a committed checkpoint");
    } finally {
      committedPartialRepo.dispose();
    }
  }

  {
    const partialRepo = originRepo({ files: { "src/a.ts": "base a\n", "src/b.ts": "base b\n" } });
    try {
      const base = spawnGit(partialRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(partialRepo.repoRoot, base, {
        first: { writes: { "src/a.ts": "first a\n", "src/b.ts": "first b\n" } },
        finisher: { writes: { "src/a.ts": "base a\n", "src/new.ts": "new\n" } },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(spawnGit(partialRepo.repoRoot, "show", `${result.head}:src/a.ts`), "first a");
      assert.equal(spawnGit(partialRepo.repoRoot, "show", `${result.head}:src/b.ts`), "first b");
      assert.equal(spawnGit(partialRepo.repoRoot, "show", `${result.head}:src/new.ts`), "new");
      console.log("✓ a partial finisher revert restores saved work without dropping newer files");
    } finally {
      partialRepo.dispose();
    }
  }
});

await withEnv(onGitEnv(), async () => {
  {
    const recoveryRepo = originRepo({ files: { "src/a.ts": "base\n" } });
    try {
      const base = spawnGit(recoveryRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(recoveryRepo.repoRoot, base, {
        first: { writes: {} },
        finisher: {
          writes: { "src/a.ts": "finisher checkpoint\n" },
          commits: true,
          git: [["checkout", base, "--", "src/a.ts"]],
        },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(
        spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/a.ts`),
        "finisher checkpoint",
      );
      console.log("✓ a finisher-only checkpoint survives a single-file revert");
    } finally {
      recoveryRepo.dispose();
    }
  }

  {
    const recoveryRepo = originRepo({
      files: { "src/a.ts": "base a\n", "src/b.ts": "base b\n" },
    });
    try {
      const base = spawnGit(recoveryRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(recoveryRepo.repoRoot, base, {
        first: { writes: { "src/a.ts": "first a\n", "src/b.ts": "first b\n" } },
        finisher: { writes: { "src/a.ts": "base a\n" }, throws: true },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/a.ts`), "first a");
      assert.equal(spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/b.ts`), "first b");
      console.log("✓ a cut finisher cannot drop one of two saved paths");
    } finally {
      recoveryRepo.dispose();
    }
  }

  {
    const recoveryRepo = originRepo({ files: { "src/a.ts": "a = base\n" } });
    try {
      const base = spawnGit(recoveryRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(recoveryRepo.repoRoot, base, {
        first: { writes: {} },
        finisher: {
          writes: {},
          git: [
            ["config", "--file", "src/a.ts", "a.value", "older stash"],
            ["stash", "push", "-m", "older stash"],
            ["config", "--file", "src/a.ts", "a.value", "head checkpoint"],
            ["add", "-A"],
            ["commit", "-q", "-m", "head checkpoint"],
            ["config", "--file", "src/a.ts", "a.value", "newer stash"],
            ["stash", "push", "-m", "newer stash"],
          ],
        },
      });
      assert.equal(result.kind, "delivered");
      assert(
        spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/a.ts`).includes(
          "value = newer stash",
        ),
      );
      console.log("✓ a newer stash supersedes an older stash and its parent checkpoint");
    } finally {
      recoveryRepo.dispose();
    }
  }

  {
    const recoveryRepo = originRepo({ files: { "src/a.ts": "a = base\n" } });
    try {
      const base = spawnGit(recoveryRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(recoveryRepo.repoRoot, base, {
        first: {
          writes: { "src/a.ts": "a = committed\n" },
          commits: true,
          git: [["config", "--file", "src/a.ts", "a.value", "handover edit"]],
        },
        finisher: { writes: {}, git: [["checkout", base, "--", "src/a.ts"]] },
      });
      assert.equal(result.kind, "delivered");
      assert(
        spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/a.ts`).includes(
          "value = handover edit",
        ),
      );
      console.log("✓ a base restore cannot replace handover edits with older HEAD bytes");
    } finally {
      recoveryRepo.dispose();
    }
  }

  {
    const recoveryRepo = originRepo({
      files: { "src/a.ts": "a = base a\n", "src/b.ts": "b = base b\n" },
    });
    try {
      const base = spawnGit(recoveryRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(recoveryRepo.repoRoot, base, {
        first: {
          writes: { "src/a.ts": "a = first a\n", "src/b.ts": "b = first b\n" },
          commits: true,
          git: [["config", "--file", "src/b.ts", "b.value", "handover edit"]],
        },
        finisher: { writes: {}, git: [["checkout", "HEAD", "--", "src/b.ts"]] },
      });
      assert.equal(result.kind, "delivered");
      assert.equal(spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/a.ts`), "a = first a");
      assert(
        spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/b.ts`).includes(
          "value = handover edit",
        ),
      );
      console.log("✓ committed checkpoints cannot mask an uncommitted handover edit");
    } finally {
      recoveryRepo.dispose();
    }
  }

  {
    const recoveryRepo = originRepo({ files: { "src/a.ts": "[a]\n\tvalue = base\n" } });
    try {
      const base = spawnGit(recoveryRepo.repoRoot, "rev-parse", "HEAD");
      const result = await visit(recoveryRepo.repoRoot, base, {
        first: { writes: {} },
        finisher: {
          writes: {},
          git: [
            ["config", "--file", "src/a.ts", "a.value", "older stash"],
            ["stash", "push", "-m", "older stash"],
            ["config", "--file", "src/a.ts", "a.value", "head checkpoint"],
            ["add", "-A"],
            ["commit", "-q", "-m", "head checkpoint"],
            ["config", "--file", "src/a.ts", "a.value", "base"],
            ["add", "-A"],
            ["stash", "push", "-m", "newer revert stash"],
            ["config", "--file", "src/after.txt", "a.b", "c"],
          ],
        },
      });
      assert.equal(result.kind, "delivered");
      assert(
        spawnGit(recoveryRepo.repoRoot, "show", `${result.head}:src/a.ts`).includes(
          "value = base",
        ),
      );
      console.log("✓ a newer stash can revert a path to its base bytes");
    } finally {
      recoveryRepo.dispose();
    }
  }
});

await withEnv(onGitEnv(), async () => {
  const revertRepo = originRepo({ files: { "src/a.ts": "base a\n", "src/b.ts": "base b\n" } });
  try {
    const base = spawnGit(revertRepo.repoRoot, "rev-parse", "HEAD");
    const result = await visit(revertRepo.repoRoot, base, {
      first: { writes: { "src/a.ts": "first a\n", "src/b.ts": "first b\n" } },
      finisher: {
        writes: { "src/b.ts": "base b\n" },
        git: [
          ["add", "-A"],
          ["commit", "-q", "-m", "finisher concern"],
        ],
      },
    });
    assert.equal(result.kind, "delivered");
    assert.equal(spawnGit(revertRepo.repoRoot, "show", `${result.head}:src/a.ts`), "first a");
    assert.equal(spawnGit(revertRepo.repoRoot, "show", `${result.head}:src/b.ts`), "base b");
    console.log("✓ a newer committed revert is not overwritten by older saved bytes");
  } finally {
    revertRepo.dispose();
  }
});

await withEnv(onGitEnv(), async () => {
  const resetRepo = originRepo({
    files: { "src/a.txt": "base a\n", "src/b.txt": "base b\n" },
  });
  try {
    const base = spawnGit(resetRepo.repoRoot, "rev-parse", "HEAD");
    const result = await visit(resetRepo.repoRoot, base, {
      first: { writes: { "src/a.txt": "checkpoint a\n" }, commits: true },
      finisher: {
        writes: { "src/c.txt": "new concern\n" },
        git: [
          ["reset", "--hard", "main"],
          ["add", "-A"],
          ["commit", "-m", "unrelated concern"],
        ],
      },
    });
    assert.equal(result.kind, "delivered");
    assert.equal(
      spawnGit(resetRepo.repoRoot, "show", `${result.head}:src/a.txt`),
      "checkpoint a",
    );
    assert.equal(spawnGit(resetRepo.repoRoot, "show", `${result.head}:src/c.txt`), "new concern");
    console.log("✓ a reset followed by an unrelated commit cannot erase a checkpoint");
  } finally {
    resetRepo.dispose();
  }
});

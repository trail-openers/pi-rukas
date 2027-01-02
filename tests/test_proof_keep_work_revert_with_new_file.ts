import assert from "node:assert/strict";
import { withEnv } from "../extension/smoke-tests/lib/env-scope.ts";
import { onGitEnv, spawnGit } from "../extension/smoke-tests/lib/lean-direct-git.ts";
import { runDirectCase } from "../extension/smoke-tests/lib/lean-direct-on-arm.ts";

await withEnv(onGitEnv(), async () => {
  const result = await runDirectCase({
    turns: [
      { writes: { "src/a.ts": "saved work\n" } },
      {
        writes: { "src/a.ts": "base\n", "src/new.ts": "new work\n" },
        git: [["restore", "--worktree", "--source=HEAD", "--", "."]],
        dies: {},
      },
    ],
    directFirst: true,
    freshPr: true,
    baseFiles: { "src/a.ts": "base\n" },
  });
  try {
    assert.equal(
      spawnGit(result.repoRoot, "show", `${result.head}:src/a.ts`),
      "saved work",
      "a cut finisher must not lose the saved source while retaining a new file",
    );
    console.log("saved source survived");
  } finally {
    result.repository.dispose();
  }
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withEnv } from "./lib/env-scope.ts";
import { writeFakeForge } from "./lib/lean-land-fake-forge.ts";
import { cleanupRoots, gitEnv, makeRepo } from "./lib/lean-review-fixtures.ts";
import { reviewDeps } from "../src/lean/review-deps.ts";

const bin = mkdtempSync(path.join(tmpdir(), "review-pr-comment-"));
try {
  const { repoRoot, origin } = makeRepo();
  const forge = writeFakeForge(bin, {
    origin,
    branch: "lean/issue-7",
    issueBody: "body",
    row: { isCrossRepository: true },
  });
  await withEnv(
    {
      ...gitEnv(),
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      PI_ENSEMBLE_FORGE: "github",
    },
    async () => {
      const deps = reviewDeps(false);
      let refused = false;
      try {
        await deps.prComment?.(repoRoot, 42, "review-switched-off disclosure");
      } catch {
        refused = true;
      }
      assert(
        refused,
        "a PR comment must refuse a forge row that does not prove it belongs to this repository",
      );
      assert(
        !forge.read().comments.includes("review-switched-off disclosure"),
        "the cross-repository PR must not receive the skipped-review disclosure",
      );
    },
  );
} finally {
  cleanupRoots();
  rmSync(bin, { recursive: true, force: true });
}

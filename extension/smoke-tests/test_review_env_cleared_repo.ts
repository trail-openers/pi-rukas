#!/usr/bin/env bun
/** Regression: env -i must not inherit GH_REPO and skip a dirty publish. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import { withEnv } from "./lib/env-scope.ts";

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-env-cleared-repo-"));
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, "example-private-term\n", "utf8");
try {
  await withEnv(
    {
      PI_ENSEMBLE_PUBLIC_DENYLIST: denylist,
      PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
      GH_REPO: "github.com/private-owner/private-repo",
      GH_HOST: "github.com",
    },
    async () => {
      resetDenylistCacheForTests();
      resetVisibilityCacheForTests();
      const decision = await inspectCommand(
        'env -i PATH=/usr/local/bin:/usr/bin:/bin gh pr create --body "dirty example-private-term"',
        dir,
        undefined,
        () => readPublicDenylist(),
        {
          remoteUrl: async () => "https://github.com/public-owner/public-repo.git",
          visibility: async (target) =>
            target.owner === "private-owner" && target.repo === "private-repo",
        },
      );
      assert(decision !== undefined, "env -i clears GH_REPO instead of skipping the dirty publish");
    },
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

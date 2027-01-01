#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import {
  readPublicDenylist,
  resetDenylistCacheForTests,
} from "../src/public-denylist.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import { withEnv } from "./lib/env-scope.ts";

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-env-unset-"));
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, "example-private-term\n", "utf8");
try {
  await withEnv(
    {
      PI_ENSEMBLE_PUBLIC_DENYLIST: denylist,
      GH_REPO: "github.com/private-owner/private-repo",
    },
    async () => {
      resetDenylistCacheForTests();
      resetVisibilityCacheForTests();
      const decision = await inspectCommand(
        'env -u GH_REPO gh pr create --body "dirty example-private-term"',
        dir,
        undefined,
        () => readPublicDenylist(),
        {
          remoteUrl: async () => "https://github.com/public-owner/public-repo.git",
          visibility: async (target) =>
            target.owner === "private-owner" && target.repo === "private-repo",
        },
      );
      assert(
        decision !== undefined,
        "env -u GH_REPO must use the clone origin, not the stale process GH_REPO target",
      );
    },
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

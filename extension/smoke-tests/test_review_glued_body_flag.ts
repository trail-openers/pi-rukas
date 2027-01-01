#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import { withEnv } from "./lib/env-scope.ts";

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-glued-body-flag-"));
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, "private-repo\n", "utf8");
try {
  await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: denylist }, async () => {
    resetDenylistCacheForTests();
    resetVisibilityCacheForTests();
    const decision = await inspectCommand(
      'gh pr create --body "-Rgithub.com/private-owner/private-repo"',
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
      "a glued -R-looking body value is text, not a repository flag, and must not inherit a private target verdict",
    );
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

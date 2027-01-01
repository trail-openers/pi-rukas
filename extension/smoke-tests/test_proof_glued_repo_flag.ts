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

const dir = mkdtempSync(path.join(tmpdir(), "proof-glued-repo-flag-"));
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, "example-private-term\n", "utf8");
try {
  await withEnv(
    { PI_ENSEMBLE_PUBLIC_DENYLIST: denylist, PI_ENSEMBLE_PUBLIC_HYGIENE: "1" },
    async () => {
      resetDenylistCacheForTests();
      resetVisibilityCacheForTests();
      const command = [
        "gh",
        "-Rother/proj",
        "pr",
        "create",
        "--body",
        '"dirty example-private-term"',
      ].join(" ");
      const decision = await inspectCommand(command, dir, undefined, () => readPublicDenylist(), {
        remoteUrl: async () => "https://github.com/acme/widget.git",
        visibility: async () => true,
      });
      assert(decision !== undefined, "a glued -R target must not inherit a private origin verdict");
      assert(
        decision.reason.includes("other/proj"),
        "the refusal must name the repository named by the glued -R flag",
      );
    },
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

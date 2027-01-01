#!/usr/bin/env bun
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import childGuards from "../src/child-guards.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

await withEnv(
  {
    PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined,
    PI_ENSEMBLE_ROLE: undefined,
    PI_ENSEMBLE_SUBAGENT_MODE: undefined,
    PI_ENSEMBLE_TRUST_MODE: undefined,
    PI_ENSEMBLE_SANDBOX_MODE: undefined,
    PI_ENSEMBLE_STRICT_PERMISSIONS: undefined,
    PI_ENSEMBLE_WRITE_ROOT: undefined,
    PI_ENSEMBLE_WRITE_REPO: undefined,
    PI_ENSEMBLE_WRITE_SCRATCH: undefined,
    PI_ENSEMBLE_WRITE_FENCE: undefined,
  },
  async () => {
    const fake = makeFakePi();
    childGuards(fake as unknown as ExtensionAPI);
    const commands = [
      "function f { claude auth logout; }; f",
      "bash -c 'function f { claude auth logout; }; f'",
      "bash <<'EOF'\nfunction f { claude auth logout; }; f\nEOF",
    ];
    const missed: string[] = [];
    for (const command of commands) {
      const result = (await dispatch(fake, "bash", command)) as { block?: boolean } | undefined;
      if (result?.block !== true) missed.push(command);
    }
    assert.deepEqual(missed, [], `bash function bodies bypassed the auth guard: ${JSON.stringify(missed)}`);
  },
);

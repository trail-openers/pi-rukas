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
    const command = "echo $(case x in x) case y in y) claude auth logout;; esac;; esac)";
    const result = (await dispatch(fake, "bash", command)) as { block?: boolean };
    assert.equal(result?.block, true, `nested case in a command substitution was allowed: ${command}`);
  },
);

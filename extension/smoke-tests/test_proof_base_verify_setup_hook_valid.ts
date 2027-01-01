#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execp } from "../src/exec.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { ON_SPEC_BODY, runDirectCase } from "./lib/lean-direct-on-arm.ts";

const fast =
  "if [ -f generated.txt ]; then echo fast-green; exit 0; else echo generated.txt missing; exit 1; fi";
const ran = await withEnv({ PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" }, () =>
  runDirectCase({
    turns: [{}],
    directFirst: true,
    suiteFiles: [],
    baseFiles: {},
    setupHook: "touch generated.txt",
    telemetryGate: {
      verify: { fast, full: "true", test: "pytest -q {file}" },
      testDir: "tests",
      testGlob: "*_test.ts",
    },
    telemetry: {
      exec: gitExec,
      loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
      fetchIssueBody: async () => ON_SPEC_BODY,
    },
  }),
);
assert(
  ran.prompts.length > 0,
  "the base setup hook must provision the same fast-tier inputs before the developer is dispatched",
);

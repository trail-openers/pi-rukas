#!/usr/bin/env bun
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import type { CiDeps } from "../src/lean/ci-deps.ts";
import { ciOutcome } from "../src/lean/ci.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { ROOTS, ciLandLog } from "./lib/lean-ci-land-fixture.ts";
import { fakeRun } from "./lib/work-lean-verb-fixture.ts";

const fixture = ciLandLog(78, { clockMs: 0 });
let attempt = 1;
let clock = 0;
const deps: CiDeps = {
  exec: async (cmd: string) => {
    const reply = (value: unknown) => ({ stdout: JSON.stringify(value) });
    if (cmd.startsWith("gh pr view "))
      return reply({
        state: "OPEN",
        mergeStateStatus: "CLEAN",
        headRefOid: fixture.head,
        baseRefName: "main",
      });
    if (cmd.startsWith("gh pr checks ")) return reply([{ name: "build (linux)", bucket: "fail" }]);
    if (cmd.startsWith("gh run list "))
      return reply([{ databaseId: 5, attempt, status: "completed", conclusion: "failure" }]);
    if (cmd.startsWith("gh run rerun ")) {
      attempt += 1;
      return { stdout: "" };
    }
    return { stdout: "" };
  },
  loadConfig: async () => ({
    ...defaultConfig(),
    verify: { ...defaultConfig().verify, full: "true" },
  }),
  sleep: async (ms: number) => {
    clock += ms;
    fixture.tick(ms);
  },
  now: () => clock,
  forge: async () => ({ forge: "github" }) as never,
};

try {
  const outcome = await ciOutcome(fixture.ctx, deps);
  const entry = leanIssueResult(
    fakeRun({
      code: 10,
      state: "handed-back",
      steps: [...fixture.ctx.steps, { key: "78:ci:0", state: "ci", startedAt: 1, outcome }],
    }).run,
    10,
  );
  assert.deepEqual(entry.mostFrequentFailingCheck, {
    name: "build (linux)",
    count: 2,
  });
} finally {
  for (const root of ROOTS.splice(0)) rmSync(root, { recursive: true, force: true });
}

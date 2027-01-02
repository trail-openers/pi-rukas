import assert from "node:assert/strict";
import { mock } from "bun:test";
import type { HandlerCtx } from "../src/lean/engine.ts";

const actualSpawn = await import("../src/spawn.ts");
const actualContinuation = await import("../src/developer-session-continuation.ts");
let continuationArgs: { workCycleTrust?: boolean } | undefined;

mock.module("../src/spawn.ts", () => ({
  ...actualSpawn,
  spawnSpecialist: async () => ({
    role: "developer",
    ok: true,
    text: "Task complete",
    toolUses: [],
    ms: 1,
    exitCode: 0,
    transcriptPath: "/tmp/required-output-proof-session",
  }),
}));
mock.module("../src/developer-session-continuation.ts", () => ({
  ...actualContinuation,
  spawnDeveloperContinuationChild: async (args: { workCycleTrust?: boolean }) => {
    continuationArgs = args;
    return { ok: true as const, text: "Task complete\n## Gate table\npassed" };
  },
}));

const { directDeps } = await import("../src/lean-direct-handler.ts");
const ctx = {
  repoRoot: "/tmp",
  issue: 1,
  requiredOutputs: ["Gate table"],
  run: { requiredOutputs: ["Gate table"], counters: { buildAttempts: 0 } },
} as HandlerCtx;
const deps = directDeps(true, "/tmp", ctx);
await deps.dispatch(
  { role: "developer", prompt: "implement", cwd: "/tmp" },
  { writeFence: { root: "/tmp", repo: "/tmp", scratch: "/tmp" } },
);
assert.equal(
  continuationArgs?.workCycleTrust,
  true,
  "a headless lean continuation must inherit the original child's trust stamp",
);

#!/usr/bin/env bun
/** Drive the real spawn finally hook with an offline stub child, never Pi. */

// Must stay first: role prompts are resolved when src/roles.ts is loaded.
import "./lib/cancel-prompts.ts";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { installStubChild } from "./lib/reviewer-child-stub.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaksKey } from "./lib/decision-fixtures.ts";

isolateLedger();
const stub = installStubChild(gitTestEnv());

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(os.tmpdir(), "pi-transcript-hook-root-"));
const agentDir = mkdtempSync(path.join(os.tmpdir(), "pi-transcript-hook-agent-"));
const cwd = mkdtempSync(path.join(os.tmpdir(), "pi-transcript-hook-cwd-"));
const runId = "abc123-def456";
const credential = ["sk-ant-api03-", "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d"].join("");

try {
  const { spawnSpecialist } = await import("../src/spawn.ts");
  const { transcriptPathFor } = await import("../src/spawn-support.ts");
  await withEnv(
    {
      PI_ENSEMBLE_RUNS_DIR: root,
      PI_AGENT_DIR: agentDir,
      PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
    },
    async () => {
      const transcript = transcriptPathFor("explore", runId);
      stub.body = () => {
        writeFileSync(transcript, `${JSON.stringify({ type: "message", text: `token=${credential}` })}\n`);
      };
      try {
        const result = await spawnSpecialist(
          { role: "explore", prompt: "offline transcript scrub", cwd },
          { runId, workCycleTrust: true },
        );
        assert(result.transcriptPath === transcript, "the spawn used the relocated transcript path");
        const bytes = readFileSync(transcript, "utf8");
        assert(!leaksKey(bytes, credential), "the real post-exit hook leaves no credential window");
        assert(bytes.includes("[REDACTED]"), "the post-exit hook used the real redactor");
        for (const line of bytes.trim().split("\n")) JSON.parse(line);
        assert(true, "the post-exit hook preserved JSONL parseability");
      } finally {
        stub.body = undefined;
      }
    },
  );
} finally {
  stub.body = undefined;
  rmSync(root, { recursive: true, force: true });
  rmSync(agentDir, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

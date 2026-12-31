#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildChildEnv } from "../src/spawn-child-env.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";

const { runAskVerb } = await import("../src/headless/ask.ts").catch(() => ({
  runAskVerb: undefined,
}));
assert.equal(typeof runAskVerb, "function", "ask verb is available");

const dir = await mkdtemp(path.join(os.tmpdir(), "ask-pi-agent-dir-"));
const repo = path.join(dir, "repo");
const sessions = path.join(dir, "sessions");
const outside = path.join(dir, "outside");
await mkdir(repo, { recursive: true });
await mkdir(outside, { recursive: true });
await writeFile(path.join(repo, "README.md"), "# fixture\n");

const saved = new Map<string, string | undefined>();
for (const key of [
  "PI_ENSEMBLE_PLAN_SESSION_DIR",
  "PI_CODING_AGENT_DIR",
  "PI_AGENT_DIR",
  "CBM_CACHE_DIR",
  "TMPDIR",
  "TMP",
  "TEMP",
]) saved.set(key, process.env[key]);
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
delete process.env.PI_CODING_AGENT_DIR;
process.env.PI_AGENT_DIR = path.join(outside, "pi-rukas-agent");
process.env.CBM_CACHE_DIR = path.join(outside, "cache");

let childPiAgentDir: string | undefined;
const reply: DispatchResult = {
  role: "explore",
  ok: true,
  text: "See `README.md`.",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
  stopReason: "stop",
};
const spawn = async (_spec: DispatchSpec, opts: Record<string, unknown>) => {
  const childTmp = path.join(sessions, "tmp", "proof-child");
  const env = buildChildEnv(
    "explore",
    {
      subagentGuardEnabled: false,
      trustChild: false,
      forge: { keepsLogin: false },
      ready: Promise.resolve(),
      stopForgeBroker: () => undefined,
    },
    opts.writeFence as never,
    childTmp,
  );
  childPiAgentDir = env.PI_CODING_AGENT_DIR;
  return reply;
};

try {
  const outcome = await runAskVerb(
    ["Where is the answer?"],
    { repoRoot: repo, host: { sendUserMessage: () => undefined } as never },
    { spawn: spawn as never, codeIndex: async () => undefined },
  );
  assert.equal(outcome.exitCode, 0);
  assert.ok(
    childPiAgentDir?.startsWith(`${sessions}${path.sep}`),
    `Pi child agent directory escaped the ask session: ${childPiAgentDir ?? "<unset>"}`,
  );
} finally {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(dir, { recursive: true, force: true });
}

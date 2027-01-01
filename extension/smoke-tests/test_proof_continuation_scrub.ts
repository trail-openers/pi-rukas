#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { FIXER_ROLE } from "../src/lean/step-budget.ts";
import { leaksKey } from "./lib/decision-fixtures.ts";
import { agentEndLine, createRpcStubStage } from "./lib/rpc-eof-stub.ts";

const stage = createRpcStubStage("proof-continuation-scrub");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "proof-continuation-scrub-"));
const session = path.join(root, "session.json");
const tree = path.join(root, "tree");
const credential = ["sk-ant-api03-", "aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d"].join("");
fs.mkdirSync(tree, { recursive: true });
fs.writeFileSync(session, '{"type":"session"}\n');
try {
  stage.installStub({ stdoutLines: [agentEndLine("finished")] });
  const writingSpawn: typeof spawn = (command, args, options) => {
    fs.writeFileSync(session, `${JSON.stringify({ type: "message", text: `token=${credential}` })}\n`);
    return spawn(command, args, options);
  };
  const outcome = await spawnDeveloperContinuationChild(
    {
      transcriptPath: session,
      role: FIXER_ROLE,
      cwd: tree,
      writeFence: { root: tree, repo: root, scratch: path.join(root, "scratch") },
      boundMs: 5_000,
      prompt: "finish",
    },
    { spawn: writingSpawn },
  );
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const bytes = fs.readFileSync(session, "utf8");
  assert.equal(leaksKey(bytes, credential), false, "the resumed child's post-exit transcript was not scrubbed");

  fs.writeFileSync(session, '{"type":"session"}\n');
  stage.installStub({ hang: true });
  let exited: Promise<void> | undefined;
  const killingSpawn: typeof spawn = (command, args, options) => {
    const child = spawn(command, args, options);
    exited = new Promise((resolve) => {
      child.once("exit", () => {
        fs.writeFileSync(session, `${JSON.stringify({ type: "message", text: `token=${credential}` })}\n`);
        resolve();
      });
    });
    return child;
  };
  const killed = await spawnDeveloperContinuationChild(
    {
      transcriptPath: session,
      role: FIXER_ROLE,
      cwd: tree,
      writeFence: { root: tree, repo: root, scratch: path.join(root, "scratch") },
      boundMs: 100,
      prompt: "finish",
    },
    { spawn: killingSpawn },
  );
  assert.equal(killed.ok, false, JSON.stringify(killed));
  assert(exited !== undefined, "the killed child was spawned");
  await exited;
  const killedBytes = fs.readFileSync(session, "utf8");
  assert.equal(leaksKey(killedBytes, credential), false, "the killed child's shutdown transcript was not scrubbed");
} finally {
  stage.dispose();
  fs.rmSync(root, { recursive: true, force: true });
}

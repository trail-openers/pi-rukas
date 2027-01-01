#!/usr/bin/env bun
/** Offline regression for the read-only ask child's shell boundary. */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { discardsUncommittedWork } from "../src/bash-command-parser.ts";
import { runAskVerb } from "../src/headless/ask.ts";
import { resolveToolPermission } from "../src/permission-guard.ts";
import { registerDestructiveGitGuard } from "../src/permission-subagent-guard.ts";
import type { DispatchSpec } from "../src/types.ts";
import { registerReviewerWriteGuard } from "../src/write-fence-reviewer.ts";
import { registerWriteFence } from "../src/write-fence.ts";

const root = path.resolve(import.meta.dirname, "../..");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ask-shell-proof-"));
const repo = path.join(tmp, "repo");
const sessions = path.join(tmp, "sessions");
await fs.mkdir(repo, { recursive: true });
await promisify(execFile)("git", ["init", "-q", repo]);
await promisify(execFile)("git", ["-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "--allow-empty", "-m", "fixture"]);
await promisify(execFile)("git", ["-C", repo, "branch", "other"]);
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
process.env.PI_ENSEMBLE_FORBID_LIVE_SPAWN = "0";
delete process.env.PI_ENSEMBLE_SANDBOX_MODE;
delete process.env.PI_ENSEMBLE_STRICT_PERMISSIONS;

let captured: { spec: DispatchSpec; opts: Record<string, unknown>; env: NodeJS.ProcessEnv } | undefined;
const injectedSpawn = async (spec: DispatchSpec, opts: Record<string, unknown>) => {
  captured = { spec, opts, env: { ...process.env } };
  return { role: spec.role, ok: true, text: "README.md", toolUses: [], exitCode: 0, stopReason: "stop" };
};
const outcome = await runAskVerb(
  ["question"],
  { repoRoot: repo, host: { sendUserMessage() {}, emit() {} } },
  { spawn: injectedSpawn as never, codeIndex: async () => undefined },
);
assert.equal(outcome.exitCode, 0);
assert.ok(captured);
const { spec, opts, env: capturedEnv } = captured;
const extraArgs = Array.isArray(opts.extraArgs) ? opts.extraArgs.map(String) : [];
const bashExcluded = extraArgs.some((arg, index) => {
  if (arg !== "--exclude-tools") return false;
  return String(extraArgs[index + 1] ?? "").split(",").some((name) => name === "bash" || name === "bash*");
});

const command = "oo git checkout other";
const agents = JSON.parse(await fs.readFile(path.join(root, "agents.json"), "utf8")) as {
  agent: Record<string, { permission?: Record<string, unknown> }>;
};
const verdict = resolveToolPermission("bash", spec.role, {}, {}, agents.agent, command);
const env: NodeJS.ProcessEnv = {
  ...capturedEnv,
  PI_ENSEMBLE_ROLE: spec.role,
  PI_ENSEMBLE_WRITE_ROOT: sessions,
  PI_ENSEMBLE_WRITE_REPO: repo,
  PI_ENSEMBLE_WRITE_SCRATCH: sessions,
  PI_ENSEMBLE_WRITE_FENCE: "1",
  PI_ENSEMBLE_REVIEWER_WRITE_GUARD: "1",
  PI_ENSEMBLE_CHILD_TMP: sessions,
  TMPDIR: sessions,
};
for (const key of ["PI_ENSEMBLE_ALLOW_DESTRUCTIVE_GIT", "PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER"]) delete env[key];
Object.assign(process.env, env);

const handlers: Array<(event: unknown) => Promise<unknown>> = [];
const pi = {
  on(event: string, handler: (event: unknown) => Promise<unknown>) {
    if (event === "tool_call") handlers.push(handler);
  },
};
registerWriteFence(pi as never);
registerReviewerWriteGuard(pi as never, { env, cwd: repo });
registerDestructiveGitGuard(pi as never);
const results: unknown[] = [];
for (const handler of handlers) {
  results.push(await handler({ toolName: "bash", input: { command } }));
}
const blocked = verdict !== "allow" || results.some((result) => (result as { block?: boolean })?.block === true);
assert.ok(
  bashExcluded || blocked,
  `ask child can run ${command}; destructive=${String(discardsUncommittedWork(command))}, verdict=${verdict}`,
);

#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "ask-strict-permission-"));
const handlers: Array<(event: unknown, ctx?: unknown) => Promise<unknown>> = [];
const pi = {
  on(name: string, handler: (event: unknown, ctx?: unknown) => Promise<unknown>) {
    if (name === "tool_call") handlers.push(handler);
  },
  getAllTools: () => [],
  getActiveTools: () => [],
  setActiveTools: () => undefined,
} as never;
const names = [
  "PI_ENSEMBLE_ROLE",
  "PI_ENSEMBLE_SUBAGENT_MODE",
  "PI_ENSEMBLE_ASK_READ_ONLY",
  "PI_ENSEMBLE_REVIEWER_UNISOLATED",
  "PI_ENSEMBLE_WRITE_FENCE",
  "PI_ENSEMBLE_REVIEWER_WRITE_GUARD",
  "PI_ENSEMBLE_CHILD_TMP",
  "PI_ENSEMBLE_WRITE_ROOT",
  "PI_ENSEMBLE_WRITE_REPO",
  "PI_ENSEMBLE_WRITE_SCRATCH",
  "PI_ENSEMBLE_FORGE_PROTECTED_PATHS",
  "PI_ENSEMBLE_REFUSAL_LOOP_TMP",
  "PI_ENSEMBLE_RUNS_DIR",
  "PI_ENSEMBLE_DIR",
  "PI_ENSEMBLE_STRICT_PERMISSIONS",
  "PI_ENSEMBLE_TRUST_MODE",
  "PI_ENSEMBLE_SANDBOX_MODE",
] as const;
const saved = new Map(names.map((name) => [name, process.env[name]]));
async function blocked(toolName: string, input: unknown): Promise<boolean> {
  for (const handler of handlers) {
    const result = (await handler({ toolName, input }, { hasUI: false })) as
      | { block?: boolean }
      | undefined;
    if (result?.block === true) return true;
  }
  return false;
}
try {
  process.env.PI_ENSEMBLE_ROLE = "explore";
  process.env.PI_ENSEMBLE_SUBAGENT_MODE = "1";
  process.env.PI_ENSEMBLE_ASK_READ_ONLY = "1";
  process.env.PI_ENSEMBLE_REVIEWER_UNISOLATED = "1";
  process.env.PI_ENSEMBLE_WRITE_FENCE = "1";
  process.env.PI_ENSEMBLE_REVIEWER_WRITE_GUARD = "1";
  process.env.PI_ENSEMBLE_CHILD_TMP = root;
  process.env.PI_ENSEMBLE_WRITE_ROOT = root;
  process.env.PI_ENSEMBLE_WRITE_REPO = root;
  process.env.PI_ENSEMBLE_WRITE_SCRATCH = root;
  process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS = path.join(root, "no-credentials");
  process.env.PI_ENSEMBLE_REFUSAL_LOOP_TMP = root;
  process.env.PI_ENSEMBLE_RUNS_DIR = root;
  process.env.PI_ENSEMBLE_DIR = path.resolve(import.meta.dirname, "../..");
  process.env.PI_ENSEMBLE_STRICT_PERMISSIONS = "1";
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_TRUST_MODE");
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_SANDBOX_MODE");
  registerSubagentGuard(pi);
  assert.equal(
    await blocked("bash", { command: "git -c core.fsmonitor=false status" }),
    false,
    "headless ask must be able to run its documented read-only git inspection",
  );
  assert.equal(
    await blocked("mcp__codebase_memory__list_projects", {}),
    false,
    "headless ask must be able to discover the available code-index project",
  );
} finally {
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
}
console.log("headless ask strict permission path allows read-only inspection");

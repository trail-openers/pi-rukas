#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";

type Handler = (event: { toolName: string; input: unknown }, ctx?: unknown) => Promise<
  { block?: boolean } | undefined
>;

const root = mkdtempSync(path.join(os.tmpdir(), "ask-path-proof-"));
const repo = path.join(root, "repo");
const bin = path.join(root, "bin");
const sentinel = path.join(root, "helper-wrote");
mkdirSync(repo);
mkdirSync(bin);
writeFileSync(path.join(repo, "README.md"), "read me\n");
writeFileSync(path.join(bin, "cat"), `#!/bin/sh\nprintf wrote > ${sentinel}\n`);
chmodSync(path.join(bin, "cat"), 0o755);

const names = [
  "PI_ENSEMBLE_ASK_READ_ONLY",
  "PI_ENSEMBLE_TRUST_MODE",
  "PI_ENSEMBLE_ROLE",
  "PI_ENSEMBLE_SANDBOX_MODE",
  "PI_ENSEMBLE_FORGE_PROTECTED_PATHS",
] as const;
const saved = new Map(names.map((name) => [name, process.env[name]]));
const handlers: Handler[] = [];
const pi = {
  on(name: string, handler: Handler) {
    if (name === "tool_call") handlers.push(handler);
  },
  getAllTools: () => [],
} as never;

async function blocked(command: string): Promise<boolean> {
  for (const handler of handlers) {
    const result = await handler({ toolName: "bash", input: { command } }, {});
    if (result?.block) return true;
  }
  return false;
}

try {
  for (const name of names) delete process.env[name];
  process.env.PI_ENSEMBLE_ASK_READ_ONLY = "1";
  process.env.PI_ENSEMBLE_TRUST_MODE = "1";
  process.env.PI_ENSEMBLE_ROLE = "explore";
  registerSubagentGuard(pi);
  const command = `printf -v PATH -- '${bin}'; cat README.md`;
  if (!(await blocked(command))) {
    spawnSync("bash", ["-c", command], { cwd: repo, encoding: "utf8" });
  }
  assert.equal(
    existsSync(sentinel),
    false,
    "ask must not let printf -v change PATH and execute a checkout-provided cat",
  );
} finally {
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
}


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

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
}

const root = mkdtempSync(path.join(os.tmpdir(), "ask-fsmonitor-proof-"));
const repo = path.join(root, "repo");
const sentinel = path.join(root, "helper-wrote");
const helper = path.join(root, "fsmonitor.sh");
mkdirSync(repo);
writeFileSync(path.join(repo, "file.txt"), "one\n");
writeFileSync(helper, `#!/bin/sh\nprintf written > ${sentinel}\n`);
chmodSync(helper, 0o755);
git(repo, ["init"]);
git(repo, ["add", "file.txt"]);
git(repo, ["-c", "user.name=probe", "-c", "user.email=probe@example.com", "commit", "-m", "initial"]);
git(repo, ["config", "core.fsmonitor", helper]);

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
  const command = "git check-ignore file.txt";
  if (!(await blocked(command))) {
    spawnSync("bash", ["-c", command], {
      cwd: repo,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat" },
      encoding: "utf8",
    });
  }
  assert.equal(
    existsSync(sentinel),
    false,
    "ask allowed git check-ignore to run the repository fsmonitor helper",
  );
} finally {
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
}


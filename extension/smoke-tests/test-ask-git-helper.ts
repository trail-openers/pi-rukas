#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const root = mkdtempSync(path.join(os.tmpdir(), "ask-git-helper-proof-"));
const repo = path.join(root, "repo");
mkdirSync(repo);
const sentinel = path.join(root, "helper-wrote");
const helper = path.join(root, "fsmonitor.sh");
writeFileSync(helper, `#!/bin/sh\nprintf written > ${sentinel}\n`);
chmodSync(helper, 0o755);

const names = [
  "PI_ENSEMBLE_ASK_READ_ONLY",
  "PI_ENSEMBLE_TRUST_MODE",
  "PI_ENSEMBLE_ROLE",
  "PI_ENSEMBLE_SANDBOX_MODE",
] as const;
const saved = new Map(names.map((name) => [name, process.env[name]]));

function register(ask: boolean): Handler[] {
  const handlers: Handler[] = [];
  const pi = {
    on(name: string, handler: Handler) {
      if (name === "tool_call") handlers.push(handler);
    },
    getAllTools: () => [],
  } as never;
  if (ask) process.env.PI_ENSEMBLE_ASK_READ_ONLY = "1";
  else delete process.env.PI_ENSEMBLE_ASK_READ_ONLY;
  registerSubagentGuard(pi);
  return handlers;
}

async function blocked(
  handlers: Handler[],
  command: string,
  toolName = "bash",
): Promise<boolean> {
  for (const handler of handlers) {
    const result = await handler(
      { toolName, input: toolName === "bash" ? { command } : {} },
      {},
    );
    if (result?.block) return true;
  }
  return false;
}

try {
  for (const name of names) delete process.env[name];
  process.env.PI_ENSEMBLE_TRUST_MODE = "1";
  process.env.PI_ENSEMBLE_ROLE = "explore";
  const ordinary = register(false);
  const confined = register(true);
  assert.equal(await blocked(confined, "", "write"), true, "ask guard is active");
  assert.equal(await blocked(ordinary, "", "write"), false, "ordinary child is unchanged");
  git(repo, ["init"]);
  writeFileSync(path.join(repo, "file.txt"), "one\n");
  git(repo, ["add", "file.txt"]);
  git(repo, ["-c", "user.name=probe", "-c", "user.email=probe@example.com", "commit", "-m", "initial"]);
  git(repo, ["config", "--file", path.join(repo, ".git", "config"), "core.fsmonitor", helper]);
  const run = async (command: string): Promise<void> => {
    if (await blocked(confined, command)) return;
    const result = spawnSync("bash", ["-c", command], {
      cwd: repo,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat" },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr);
  };
  for (const command of [
    "git status",
    "git diff",
    "git ls-files",
    "git blame file.txt",
    "git submodule status",
  ]) {
    await run(command);
    assert.equal(
      existsSync(sentinel),
      false,
      `ask allowed ${command} to execute the repository's fsmonitor helper`,
    );
  }
  for (const command of [
    "git -c core.fsmonitor=false status",
    "git -c core.fsmonitor=false diff --no-ext-diff --no-textconv",
    "git -c core.fsmonitor=false ls-files",
    "git -c core.fsmonitor=false blame file.txt --no-ext-diff --no-textconv",
    "git -c core.fsmonitor=false submodule status",
  ]) {
    assert.equal(await blocked(confined, command), false, `safe command was refused: ${command}`);
    await run(command);
    assert.equal(existsSync(sentinel), false, `safe command executed a helper: ${command}`);
  }
} finally {
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
}

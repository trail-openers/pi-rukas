#!/usr/bin/env bun
/**
 * The `.pi/worktree-setup` hook runs under a wall clock (`worktree-provision-hook.ts`). A hook that hangs
 * is stopped when the clock runs out, its process tree is killed, and the result names the timeout as the
 * reason. Judged by a hook that backgrounds a grandchild and then waits: the grandchild must be gone too.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { WORKTREE_SETUP_TIMEOUT_MS, runHookProvisioning } from "../src/worktree-provision-hook.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(tmpdir(), "worktree-setup-timeout-"));
const repo = path.join(root, "repo");
const wt = path.join(root, "wt");
mkdirSync(path.join(repo, ".pi"), { recursive: true });
mkdirSync(wt);
const pidFile = path.join(root, "grandchild.pid");
const hook = path.join(repo, ".pi", "worktree-setup");
writeFileSync(hook, `sleep 30 &\necho $! > ${pidFile}\nwait\n`);

const started = Date.now();
const result = await runHookProvisioning(execp, repo, wt, hook, undefined, 500);
const elapsed = Date.now() - started;

assert(elapsed < 10_000, `the hook is stopped at its wall clock, not at its own end (${elapsed} ms)`);
assert(
  result.problem === ".pi/worktree-setup exceeded its 500 ms wall clock; its process tree was killed",
  `the problem names the hook, the wall clock figure and the process-tree kill (${result.problem ?? "none"})`,
);
assert(
  WORKTREE_SETUP_TIMEOUT_MS === 10 * 60_000,
  `the default wall clock is ten minutes (${String(WORKTREE_SETUP_TIMEOUT_MS)} ms)`,
);
assert(result.hookFailed === true, "the hook is reported as failed, not as a clean pass");

// The grandchild was killed with its group. Its parent is gone, so it is reaped by init; allow a moment.
const grandchild = Number(readFileSync(pidFile, "utf8").trim());
let alive = true;
for (let i = 0; i < 20 && alive; i++) {
  try {
    process.kill(grandchild, 0);
    await new Promise((r) => setTimeout(r, 100));
  } catch {
    alive = false;
  }
}
assert(!alive, `the hook's grandchild (${grandchild}) is killed with the hook`);

rmSync(root, { recursive: true, force: true });
if (failures() > 0) {
  console.log("FAIL test-worktree-setup-hook-timeout");
  process.exit(1);
}
console.log("PASS test-worktree-setup-hook-timeout");

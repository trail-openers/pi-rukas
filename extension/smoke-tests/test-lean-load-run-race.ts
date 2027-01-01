#!/usr/bin/env bun
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadRun } from "../src/lean/state-store.ts";
import { createRun, leanStateFile, saveRun } from "../src/lean/state.ts";
import { selfIdentity } from "../src/process-liveness.ts";

const repoRoot = path.resolve(import.meta.dir, "..", "..");
const dir = mkdtempSync(path.join(tmpdir(), "review-load-run-race-"));
const marker = path.join(dir, "go");
const ready = path.join(dir, "ready");
const done = path.join(dir, "done");
const initialFile = path.join(dir, "initial.json");
const identity = selfIdentity();
const run = createRun({
  issue: 1,
  version: "test",
  models: {},
  baseSha: "0".repeat(40),
  branch: "feature/issue-1",
});
run.state = "direct";
run.owner = { ...identity, pid: 4_294_967_200, startTime: "1", alive: true };
run.steps = Array.from({ length: 30_000 }, (_, i) => ({
  key: `1:ready:${i}`,
  state: "ready" as const,
  startedAt: 1,
  endedAt: 2,
  outcome: { kind: "ok" as const },
}));
run.steps.push({
  key: "1:direct:30000",
  state: "direct",
  startedAt: 1,
});
saveRun(dir, run);
writeFileSync(initialFile, JSON.stringify(run));

const script = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { saveRun } from "./extension/src/lean/state-store.ts";
const dir = process.env.RACE_DIR!;
const initial = JSON.parse(readFileSync(dir + "/initial.json", "utf8"));
writeFileSync(dir + "/ready", "ready");
while (!existsSync(dir + "/go")) await Bun.sleep(1);
await Bun.sleep(30);
const terminal = { ...initial, state: "handed-back", result: { code: 10, reason: "terminal" }, steps: [] };
saveRun(dir, terminal);
writeFileSync(dir + "/done", "done");
`;
const child = Bun.spawn(["bun", "-e", script], {
  cwd: repoRoot,
  env: { ...process.env, RACE_DIR: dir },
  stdout: "ignore",
  stderr: "inherit",
});
try {
  while (!existsSync(ready)) await Bun.sleep(1);
  writeFileSync(marker, "go");
  loadRun(dir, 1);
  while (!existsSync(done)) await Bun.sleep(1);
  await Bun.sleep(50);
  const raw = JSON.parse(readFileSync(leanStateFile(dir, 1), "utf8")) as {
    state?: string;
    result?: { reason?: string };
  };
  assert.equal(
    raw.state,
    "handed-back",
    "a read-time liveness refresh must not resurrect an open run",
  );
  assert.equal(
    raw.result?.reason,
    "terminal",
    "the terminal record must survive a concurrent status read",
  );
} finally {
  child.kill();
  rmSync(dir, { recursive: true, force: true });
}

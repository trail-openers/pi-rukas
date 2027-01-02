#!/usr/bin/env bun
/** A competing stale-lock claim prevents a second stealer from moving the lock. */

import assert from "node:assert/strict";
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stealWriteLock } from "../src/lean/state-store.ts";
import { formatIdentity, selfIdentity } from "../src/process-liveness.ts";

const dir = mkdtempSync(path.join(tmpdir(), "lean-write-lock-race-"));
const lock = path.join(dir, "run.json.write-lock");
const claim = `${lock}.steal-claim`;
const dead = formatIdentity({
  ...selfIdentity(),
  pid: 4_294_967_200,
  startTime: "1",
});

try {
  writeFileSync(lock, dead, "utf8");
  // Another stealer owns the fixed claim. This contender must not rename the
  // lock, even if the first stealer has not finished its cleanup.
  linkSync(lock, claim);
  stealWriteLock(lock, dead);
  assert.equal(
    readFileSync(lock, "utf8").trim(),
    dead,
    "a competing claim leaves the lock at its path",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("PASS test-lean-write-lock-race");

#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "fake-forge-lock-proof-"));
const file = path.join(dir, "state.json");
const marker = path.join(dir, "waiter-started");
const script = path.join(dir, "waiter.cjs");
fs.writeFileSync(file, "{}");
fs.writeFileSync(`${file}.lock`, String(process.pid));
fs.writeFileSync(
  script,
  `
  const fs = require("node:fs");
  const { withForge } = require(${JSON.stringify(path.join(import.meta.dirname, "lib/fake-forge-lock.cjs"))});
  const [file, marker] = process.argv.slice(2);
  const lock = file + ".lock";
  const originalRead = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = (target, options) => {
    const value = originalRead.call(fs, target, options);
    if (target === lock) fs.writeFileSync(marker, String(++reads));
    return value;
  };
  withForge(file, () => undefined);
  `,
);
const child = spawn(process.execPath, [script, file, marker], { stdio: "ignore" });
try {
  const end = Date.now() + 5000;
  let reads = 0;
  while (reads < 10 && Date.now() < end) {
    try {
      reads = Number(fs.readFileSync(marker, "utf8"));
    } catch {}
    if (reads < 10) await Bun.sleep(5);
  }
  assert.equal(reads >= 10, true, "the waiter must poll the live owner repeatedly");
  const guards = fs.readdirSync(dir).filter((name) => name.includes(".guard-"));
  assert.deepEqual(guards, [], "waiting for a live owner must not accumulate guard files");
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}

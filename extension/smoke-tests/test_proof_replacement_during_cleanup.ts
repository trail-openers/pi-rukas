#!/usr/bin/env bun
/** Inject at the atomic claim; removing the canonical path would reintroduce the race. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "fake-forge-lock-proof-"));
const file = path.join(dir, "state.json");
const lock = `${file}.lock`;
const marker = path.join(dir, "replacement-installed");
const script = path.join(dir, "client.cjs");
fs.writeFileSync(file, JSON.stringify({ writer: "before" }));
fs.writeFileSync(lock, "4294967200");
fs.writeFileSync(
  script,
  `
  const fs = require("node:fs");
  const { withForge } = require(${JSON.stringify(path.join(import.meta.dirname, "lib/fake-forge-lock.cjs"))});
  const [file, marker] = process.argv.slice(2);
  const lock = file + ".lock";
  const originalRename = fs.renameSync;
  const originalRm = fs.rmSync;
  const originalLink = fs.linkSync;
  let injected = false;
  fs.renameSync = (from, to) => {
    if (!injected && from === lock) {
      injected = true;
      const replacement = lock + ".replacement-injection";
      originalRm(from, { force: true });
      fs.writeFileSync(replacement, process.pid + ":replacement");
      originalLink(replacement, from);
      originalRm(replacement, { force: true });
      fs.writeFileSync(file, JSON.stringify({ writer: "replacement" }));
      fs.writeFileSync(marker, process.pid + ":replacement");
      fs.renameSync = originalRename;
    }
    return originalRename(from, to);
  };
  withForge(file, () => fs.writeFileSync(file, JSON.stringify({ writer: "stale-cleaner" })));
  `,
);
const child = spawn(process.execPath, [script, file, marker], { stdio: "ignore" });
try {
  const end = Date.now() + 5000;
  let installed = "";
  while (!installed && Date.now() < end) {
    try {
      installed = fs.readFileSync(marker, "utf8");
    } catch {}
    if (!installed) await Bun.sleep(5);
  }
  assert.notEqual(installed, "", "the replacement must be installed during stale cleanup");
  while (Date.now() < end) {
    const owner = fs.existsSync(lock) ? fs.readFileSync(lock, "utf8") : "";
    const writer = JSON.parse(fs.readFileSync(file, "utf8")).writer;
    if (owner === installed && writer === "replacement") break;
    await Bun.sleep(5);
  }
  assert.equal(fs.existsSync(lock), true, "AC1: cleanup must preserve the replacement lock");
  assert.equal(fs.readFileSync(lock, "utf8"), installed, "AC1: the replacement owner is kept");
  assert.equal(
    JSON.parse(fs.readFileSync(file, "utf8")).writer,
    "replacement",
    "AC1: cleanup must preserve the replacement state",
  );
  assert.equal(
    child.exitCode === null && child.signalCode === null,
    true,
    "the live replacement still blocks the cleaner",
  );
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}

#!/usr/bin/env bun
/**
 * test-fake-forge-state — a case may read the fake forge's state while a client a run left behind is
 * still writing it, and must never see half a file.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { writeFakeForge } from "./lib/lean-land-fake-forge.ts";

const { assert, failures } = makeAssert();
const dir = mkdtempSync(path.join(tmpdir(), "fake-forge-state-"));
try {
  // A large state keeps each write open long enough for a reader to meet it.
  const forge = writeFakeForge(dir, { origin: "", branch: "b", issueBody: "x".repeat(20_000_000) });
  let running = 4;
  for (let i = running; i > 0; i--)
    spawn(path.join(dir, "gh"), ["issue", "view", "7"], { stdio: "ignore" }).on("close", () => running--);
  let reads = 0;
  let broken = 0;
  while (running > 0) {
    try {
      forge.read();
      reads++;
    } catch {
      broken++;
    }
    await Bun.sleep(1);
  }
  assert(reads > 0 && broken === 0, `every read during a write is whole (${reads} whole, ${broken} broken)`);
  assert(forge.read().calls.length === 4, "and every client's call is kept");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failures());

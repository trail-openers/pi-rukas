#!/usr/bin/env bun
/**
 * Two out-of-band guards must be able to sweep at once in the shared fixtures directory.
 * The test-only barrier has explicit plant, sweep and cleanup phases. While one guard has
 * swept and the other has not, the parent checks every file planted by the other guard;
 * after both sweeps it checks both non-glob witnesses. Thus a cross-run deletion cannot
 * be hidden by the other guard's own cleanup or by a lucky scheduling window.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { reapStaleAc2 } from "./lib/ac2-fixture-owners.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { FIXTURES, HERE } from "./lib/verify-loop-timing-harness.ts";

const GUARD = path.join(HERE, "test-AC2-fixture-sweep-out-of-band.ts");
const GUARD_TIMEOUT_MS = 30_000;
const BARRIER_TIMEOUT_MS = 10_000;

type Result = { status: number | null; stdout: string; stderr: string };
type Witness = { pid: number; tag: string; planted: string[]; keep: string[] };
type GuardRun = { name: string; done: Promise<Result> };

function runTest(file: string, barrier: string): GuardRun {
  const child = spawn("bun", ["run", path.basename(file)], {
    cwd: HERE,
    env: { ...process.env, PI_TEST_FIXTURE_SWEEP_BARRIER: barrier },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const done = new Promise<Result>((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), GUARD_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: `${stderr}${String(error)}` });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
  return { name: path.basename(file), done };
}

function witnesses(barrier: string): Witness[] {
  const found: Witness[] = [];
  for (const file of readdirSync(barrier).filter((f) => f.endsWith(".json"))) {
    try {
      const value = JSON.parse(readFileSync(path.join(barrier, file), "utf8")) as Witness;
      if (
        typeof value.pid === "number" &&
        typeof value.tag === "string" &&
        Array.isArray(value.planted) &&
        Array.isArray(value.keep)
      )
        found.push(value);
    } catch {
      // A reader can win the race with the child's write; retry until the barrier.
    }
  }
  return found;
}

async function waitForWitnesses(barrier: string): Promise<Witness[]> {
  const deadline = Date.now() + BARRIER_TIMEOUT_MS;
  let found: Witness[] = [];
  while (Date.now() < deadline) {
    found = witnesses(barrier);
    if (found.length === 2) return found;
    await Bun.sleep(10);
  }
  return found;
}

async function waitForSweep(barrier: string, pid: number): Promise<boolean> {
  const deadline = Date.now() + BARRIER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (existsSync(path.join(barrier, `${pid}.swept`))) return true;
    await Bun.sleep(10);
  }
  return false;
}

function checkAfterSweep(owner: Witness, sibling: Witness, siblingHasSwept: boolean): void {
  const ownerGenerated = owner.planted.filter((name) => !owner.keep.includes(name));
  const ownerLeft = ownerGenerated.filter((name) => existsSync(path.join(FIXTURES, name)));
  assert(
    ownerLeft.length === 0,
    `AC2 concurrent sweep: the sweep removes its own generated names (left ${JSON.stringify(ownerLeft)})`,
  );
  const ownerKeepMissing = owner.keep.filter((name) => !existsSync(path.join(FIXTURES, name)));
  assert(
    ownerKeepMissing.length === 0,
    `AC2 concurrent sweep: the sweep leaves its own non-list witness in place (missing ${JSON.stringify(ownerKeepMissing)})`,
  );
  const siblingExpected = siblingHasSwept ? sibling.keep : sibling.planted;
  const siblingMissing = siblingExpected.filter((name) => !existsSync(path.join(FIXTURES, name)));
  assert(
    siblingMissing.length === 0,
    `AC2 concurrent sweep: the other run's files survive this sweep (${siblingHasSwept ? "non-glob witnesses" : "all planted files"}; missing ${JSON.stringify(siblingMissing)})`,
  );
}

const barrier = mkdtempSync(path.join(tmpdir(), "pi-ac2-fixture-sweep-"));
// Exercise stale-owner cleanup outside the shared fixture directory. A dead-owner name
// in the shared directory would itself be evidence to another concurrently running guard.
const staleDir = mkdtempSync(path.join(tmpdir(), "pi-ac2-stale-"));
const stale = `generated-timing-stale-999999999-2719ac2-${process.pid}.ts`;
const stalePath = path.join(staleDir, stale);
writeFileSync(stalePath, "stale\n");
reapStaleAc2(staleDir);
assert(
  !existsSync(stalePath),
  `AC2 stale-owner reaper: a dead run's tokenized leftover is removed (still present: ${stale})`,
);
rmSync(staleDir, { recursive: true, force: true });
// Start two independent guards. Default-route would spawn another guard that inherits
// BARRIER, making one logical run a second barrier participant and recursively nesting runs.
const runs = [runTest(GUARD, barrier), runTest(GUARD, barrier)];

try {
  const found = await waitForWitnesses(barrier);
  assert(
    found.length === 2,
    `AC2 concurrent barrier: both guards planted before either swept (found ${found.length})`,
  );
  if (found.length !== 2) throw new Error("concurrent barrier did not receive two witnesses");
  const names = found.flatMap((w) => w.planted);
  assert(
    new Set(names).size === names.length,
    `AC2 concurrent barrier: the two runs' generated-timing-* names are disjoint (names ${JSON.stringify(names)})`,
  );
  assert(
    new Set(found.map((w) => w.tag)).size === found.length &&
      new Set(found.map((w) => w.pid)).size === found.length,
    `AC2 concurrent barrier: each run has its own token and PID (tags ${JSON.stringify(found.map((w) => w.tag))})`,
  );
  const missing = found.flatMap((w) =>
    w.planted.filter((name) => !existsSync(path.join(FIXTURES, name))),
  );
  assert(
    missing.length === 0,
    `AC2 concurrent barrier: every planted name is present while both runs are held (missing ${JSON.stringify(missing)})`,
  );

  const [first, second] = found;
  if (!first || !second) throw new Error("missing concurrent witness");
  writeFileSync(path.join(barrier, `release-${first.pid}`), "release");
  assert(
    await waitForSweep(barrier, first.pid),
    `AC2 concurrent barrier: the first guard reached its post-sweep phase (PID ${first.pid})`,
  );
  checkAfterSweep(first, second, false);

  writeFileSync(path.join(barrier, `release-${second.pid}`), "release");
  assert(
    await waitForSweep(barrier, second.pid),
    `AC2 concurrent barrier: the second guard reached its post-sweep phase (PID ${second.pid})`,
  );
  checkAfterSweep(second, first, true);
} finally {
  // Also release every waiter on an exception, then reap the children before returning.
  writeFileSync(path.join(barrier, "release-all"), "release");
  writeFileSync(path.join(barrier, "cleanup-all"), "cleanup");
  const results = await Promise.all(runs.map((run) => run.done));
  for (const [index, result] of results.entries()) {
    assert(
      result.status === 0,
      `AC2 concurrent ${runs[index]?.name ?? index + 1}: the sweep does not delete the other run's planted names (status ${result.status}; stderr ${JSON.stringify(result.stderr.slice(-500))}; stdout ${JSON.stringify(result.stdout.slice(-500))})`,
    );
  }
  rmSync(barrier, { recursive: true, force: true });
}

if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);

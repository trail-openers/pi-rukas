#!/usr/bin/env bun
/**
 * #2954 — `startLeanRun` drops a stale `running` row, and only a LIVE row keeps
 * an issue unstartable.
 *
 * The tool keeps its own `issue → jobId` map as the answer to "is #N already
 * running", and the registry's job table says whether that job has settled. A
 * row whose job has settled is the corpse of a run — the #2954 shape, where a
 * killed lean run's row stayed forever and the issue could never be started
 * again — and dropping it is what lets the start reach the lock. The row must
 * never be the reason an issue looks busy after its job settled: the lock, which
 * the start consults next, is the only real answer to "who is working this
 * issue", and it refuses a holder this tool did not launch.
 *
 *   1. live row (the job never settles) → refuses naming the job, whatever the
 *      lock says — the mutant: dropping it anyway, which is how a wedged run
 *      stopped blocking the issue and a second run launched beside the first;
 *   2. settled row + a foreign live-owner lock → the lock's refusal answers;
 *   3. settled row + dead-owner lock → sweeps the corpse and launches;
 *   4. settled row + no lock → launches.
 *
 * Each case drives the real `startLeanRun` with a stub engine, so no child is
 * spawned, and reads the tool's decision plus the state of the issue's lock.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearJobsForTesting } from "../src/async-jobs.ts";
import type { DispatchHost } from "../src/async-jobs-lifecycle.ts";
import { startLeanRun, type RunLean } from "../src/lean-tool.ts";
import { leanLockFile } from "../src/lean/state.ts";
import { formatIdentity, selfIdentity } from "../src/process-liveness.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

/** A pid the kernel cannot hand out, so liveness says dead on every OS. */
const DEAD_PID = 4294967200;

const base = mkdtempSync(path.join(tmpdir(), "lean-row-2954-"));
const repo = path.join(base, "repo");
mkdirSync(path.join(repo, ".pi", "lean-state"), { recursive: true });

const self = selfIdentity();
const deadBody = formatIdentity({ ...self, pid: DEAD_PID, startTime: "1" });

const host: DispatchHost = { sendUserMessage: () => {} };

/** An engine that settles immediately, so the job's row leaves the registry. */
const okEngine: RunLean = (async (_repo: string, issue: number) => ({
  run: {
    issue,
    version: "t",
    models: {},
    baseSha: "",
    branch: "",
    state: "handed-back",
    steps: [],
    counters: {},
    result: { code: 10, reason: "stub" },
  },
  code: 10,
  state: "handed-back",
})) as unknown as RunLean;

/** A never-settling engine keeps the registry row alive. */
const wedgedEngine: RunLean = (() => new Promise<never>(() => undefined)) as unknown as RunLean;

function put(issue: number, body: string): void {
  writeFileSync(leanLockFile(repo, issue), body, "utf8");
}

/** The lock's path for an issue — the same one the tool reads. */
function lockOf(issue: number): string {
  return leanLockFile(repo, issue);
}

function lockExists(issue: number): boolean {
  try {
    readFileSync(lockOf(issue), "utf8");
    return true;
  } catch {
    return false;
  }
}

/** Start and report the decision, never throwing. */
async function start(issue: number) {
  try {
    return await startLeanRun(host, repo, { issue }, false, okEngine);
  } catch (err) {
    return { notice: "threw", detail: String(err) };
  }
}

/**
 * Launch through the real start so the tool's own `running` row is written by the
 * real path — there is no other door to the map, which is why the rule has to be
 * driven this way.
 */
async function launchRow(issue: number, engine: RunLean): Promise<void> {
  await startLeanRun(host, repo, { issue }, false, engine).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 0));
}

try {
  // ── 1. a row whose JOB is still live refuses, naming the job ─────────────
  {
    const issue = 101;
    await launchRow(issue, wedgedEngine);
    const r = await start(issue);
    assert(
      r.notice === "in-progress" && /job /.test(r.detail ?? ""),
      `1: a live job's row refuses and names the job (got ${r.notice} / ${String(r.detail)})`,
    );
  }

  // ── 2. settled row + a foreign live-owner lock → the LOCK answers ────────
  // A lock held by a DIFFERENT live process: the row says the tool's own run
  // settled, the lock says somebody else is working the issue. A root-owned pid
  // is used because it is live on every Linux box, unreachable to `kill(pid, 0)`
  // (EPERM, which still reads "alive"), and carries a pid namespace this process
  // cannot claim — so the judge refuses to call it a corpse.
  {
    const issue = 102;
    await launchRow(issue, okEngine); // writes the tool's row, then settles
    clearJobsForTesting(); // the registry row is gone; the tool's row is not
    put(issue, "otherhost 999999 101 1"); // a foreign live owner
    const r = await start(issue);
    assert(
      r.notice === "in-progress" &&
        /held by a run this tool did not start/.test(r.detail ?? ""),
      `2: a settled row plus a foreign live lock is refused BY THE LOCK (got ${r.notice} / ${String(r.detail)})`,
    );
    assert(lockExists(issue), "2: the foreign owner's lock is untouched");
  }

  // ── 3. settled row + a DEAD-owner lock → sweep the corpse and launch ─────
  {
    const issue = 103;
    await launchRow(issue, okEngine);
    clearJobsForTesting();
    put(issue, deadBody);
    const r = await start(issue);
    assert(
      r.notice === "launched",
      `3: a dead-owner lock is swept and the run launches (got ${r.notice})`,
    );
  }

  // ── 4. settled row and no lock at all → launch ───────────────────────────
  {
    const issue = 104;
    await launchRow(issue, okEngine);
    clearJobsForTesting();
    const r = await start(issue);
    assert(r.notice === "launched", `4: a free issue launches (got ${r.notice})`);
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}

process.exit(exit);

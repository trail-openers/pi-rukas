/**
 * Shared fixture for the #2799 overflow tests: one worktree, one scratch root, and
 * the child that floods past the develop gate's output bound.
 *
 * One worktree and one scratch tree per test FILE, not per case. Both the worktrees
 * (a repo per gate call) and the scratch root are removed by {@link tearDown}, which
 * each file calls once at its end: a case that cleaned up after itself left the
 * worktrees behind for the run's process to leak, and a harness that scattered its
 * temp dirs across `os.tmpdir()` cannot be cleaned by one removal.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CycleContext, DriverContext } from "../../src/work-driver-context.ts";
import { runSmokeGate } from "../../src/work-driver-verify-develop-gates.ts";
import { VERIFY_GATE_MAX_BUFFER } from "../../src/work-driver-verify-develop-helpers.ts";
import { runPerWorktreeVerify } from "../../src/work-driver-verify-per-worktree.ts";
import { execp } from "../../src/work-driver-verify.ts";
import { type WorkState, initialState } from "../../src/workflow-state.ts";

let failures = 0;
export function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failures += 1;
  }
}
export const failedCount = () => failures;

/** Distinctive so a test can prove which line survived, not just that some did. */
export const FAIL_LINE = "FAILED: AC9-flood.test.ts - the assertion at line 42 did not hold";
/**
 * The routing label #2799 gives an output-bound failure — the marker the cap router
 * keys on, and the thing that must NEVER sit inside the project's own stream.
 */
export const OVERFLOW_LABEL = "[verify-output-overflow]";
/** The in-stream elision notice, whose tag is deliberately not {@link OVERFLOW_LABEL}. */
export const ELISION_TAG = "[output elided]";

/**
 * The bound the develop and smoke gates pass, re-exported for the tests that print a
 * flood past it and for the formatter cases that quote it. One source, so a case that
 * floods "just past the bound" and a case that asserts the sentence names it cannot
 * drift from the constant the gates actually use.
 */
export const VERIFY_GATE_MAX_BUFFER_FOR_TEST = VERIFY_GATE_MAX_BUFFER;

/** Scratch root for this file: worktrees, smoke roots and the mutant all live under it. */
export const scratch = mkdtempSync(path.join(tmpdir(), "wt-2799-"));

/**
 * A child that floods one stream past the gates' bound and then exits.
 *
 * The flood is just past {@link VERIFY_GATE_MAX_BUFFER} — the bound the develop and
 * smoke gates actually pass — printed in chunks with a pause between them. Both
 * details matter: a flood under the bound never reaches the drain path, and an
 * instantaneous write can have the child exit before the data handler ever ran, so
 * a case that never reaches the pump proves nothing about it.
 *
 * `lastLine` is written after the flood, so a case that asserts on it proves the
 * TAIL survived the elision.
 */
export function gateFlood(
  stream: "stdout" | "stderr",
  code: number,
  lastLine?: string,
  chunks = 60,
): string {
  const w = stream === "stdout" ? "process.stdout" : "process.stderr";
  const size = Math.ceil((VERIFY_GATE_MAX_BUFFER + 64 * 1024) / chunks) + 1;
  const tail = lastLine === undefined ? "" : `${w}.write("\\n${lastLine}\\n");`;
  const stop = `if(++n===${chunks}){clearInterval(t);${tail}process.exit(${code})}`;
  return `node -e 'let n=0;const t=setInterval(()=>{${w}.write("x".repeat(${size}));${stop}},1)'`;
}

/**
 * A child that writes exactly `chunks * size` characters to stdout and exits, in
 * `chunks` writes paced by a 1 ms timer.
 *
 * The pacing is the fixture's purpose, not an accident: it is what makes a child that
 * prints faster than its bound can be stopped mid-run, which is the shape a wall-clock
 * case needs. It is also why a case that pins `total()` to the bytes the child wrote
 * must NOT use this — a timer-paced child can be reaped while its last chunk is still
 * in the pipe, so the pump comes up short by one fragment with host load. Use
 * {@link floodSync} for that.
 */
export function floodChunks(
  size: number,
  chunks: number,
  code: number,
): { cmd: string; written: number } {
  return {
    cmd:
      `node -e 'let n=0;const t=setInterval(()=>{process.stdout.write("x".repeat(${size}));` +
      `if(++n===${chunks}){clearInterval(t);process.exit(${code})}},1)'`,
    written: size * chunks,
  };
}

/**
 * A child that writes exactly `chunks * size` characters to stdout SYNCHRONOUSLY
 * (`fs.writeSync` on fd 1) and then exits, with no timer anywhere.
 *
 * Executor cases that pin a pump's `total()` to the child's own arithmetic need this
 * shape: the child cannot be reaped ahead of a synchronous write, so the pump receives
 * every character and `total()` is the number the fixture computed. The middle the
 * pump gives up is still NOT knowable from here — eviction is whole-chunk and the
 * kernel hands the pipe over in fragments — so a caller pins the accounting, never
 * the size of the elided middle.
 */
export function floodSync(
  size: number,
  chunks: number,
  code: number,
): { cmd: string; written: number } {
  return {
    cmd:
      `node -e 'const fs=require("fs");for(let i=0;i<${chunks};i++){fs.writeSync(1,"x".repeat(${size}));}` +
      `process.exit(${code})'`,
    written: size * chunks,
  };
}

/**
 * A worktree git will report a tree for: a repo with one committed file, under this
 * file's scratch root.
 */
export function makeWorktree(name: string): string {
  const dir = mkdtempSync(path.join(scratch, `wt-${name}-`));
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q", ".");
  git("config", "user.email", "smoke@invalid");
  git("config", "user.name", "smoke");
  writeFileSync(path.join(dir, "a.txt"), "1\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "init");
  return dir;
}

/** A CycleContext/DriverContext pair carrying nothing but the repo root. */
function ctxFor(repoRoot: string): CycleContext & DriverContext {
  return { repoRoot, issue: 2799 } as unknown as CycleContext & DriverContext;
}

/** The per-worktree develop gate over one worktree, through the real executor. */
export async function perWorktreeGate(
  cmd: string,
  worktree: string,
  suiteTimeoutMs = 60_000,
): Promise<{ failures: string[]; records: Array<{ cwd: string; text: string; raw?: string }> }> {
  const state = initialState(2799, 2799) as WorkState;
  state.pipelineState.worktrees = { default: worktree };
  const records: Array<{ cwd: string; text: string; raw?: string }> = [];
  await runPerWorktreeVerify({
    run: [worktree],
    execFn: execp,
    cmd,
    ctx: ctxFor(worktree),
    state,
    worktrees: { default: worktree },
    suiteTimeoutMs,
    passTimeoutMs: suiteTimeoutMs,
    perWorktreeRecords: records,
    greensRecorded: [],
    greensRefuted: [],
  });
  return { failures: records.map((r) => r.text), records };
}

/** The product-smoke gate over one worktree, through the real executor. */
export async function smokeGate(
  cmd: string,
  worktree: string,
): Promise<{ failures: string[]; notes: string[] }> {
  const repoRoot = mkdtempSync(path.join(scratch, "smoke-"));
  mkdirSync(path.join(repoRoot, ".pi"), { recursive: true });
  writeFileSync(path.join(repoRoot, ".pi", "smoke-cmd"), `${cmd}\n`);
  const gateFailures: string[] = [];
  const notes: string[] = [];
  await runSmokeGate(execp, repoRoot, [worktree], gateFailures, notes);
  return { failures: gateFailures, notes };
}

/** Undo this file's scratch tree. The driver's own env is never touched by these cases. */
export function tearDown(): void {
  rmSync(scratch, { recursive: true, force: true });
}

export { readFileSync };

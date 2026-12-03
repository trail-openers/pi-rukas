import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CycleContext, DriverContext } from "../../src/work-driver-context.ts";
import { VERIFY_SUITE_TIMEOUT_ENV } from "../../src/work-driver-verify-budget.ts";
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

/**
 * Past the bound the gates pass — the drain budget itself, not the 4 MiB the
 * gates used before #2799 — and small enough to print in a second. Derived from
 * the constant rather than hardcoded: a flood that no longer exceeds the bound
 * would quietly stop exercising the overflow path, and a case that never reaches
 * it proves nothing about it.
 */
export const FLOOD = VERIFY_GATE_MAX_BUFFER + 64 * 1024;
export const CHUNKS = 40;
const CHUNK = Math.ceil(FLOOD / CHUNKS);
/** Distinctive so a test can prove which line survived, not just that some did. */
export const FAIL_LINE = "FAILED: AC9-flood.test.ts - the assertion at line 42 did not hold";
/** What the overflow sentence must lead with (#2799). */
export const OVERFLOW_LABEL = "[verify-output-overflow]";

/**
 * One child, one stream, one verdict. The printer writes in chunks and pauses
 * between them: an instantaneous write can be reaped before the data handler
 * ever runs (the child exits and the promise settles first), and a case that
 * never reaches the overflow path proves nothing about it.
 */
export function printer(stream: "stdout" | "stderr", code: number, lastLine?: string): string {
  const w = stream === "stdout" ? "process.stdout" : "process.stderr";
  const tail = lastLine === undefined ? "" : `${w}.write("\\n${lastLine}\\n");`;
  const pump = `${w}.write("x".repeat(${CHUNK}));`;
  const stop = `if(++n===${CHUNKS}){clearInterval(t);${tail}process.exit(${code})}`;
  return `node -e 'let n=0;const t=setInterval(()=>{${pump}${stop}},1)'`;
}

export const scratch = mkdtempSync(path.join(tmpdir(), "wt-2799-"));
const savedKnobs: Record<string, string | undefined> = {};

/** Put one driver knob exactly where a case needs it, remembering the ambient value. */
export function setKnob(name: string, value: string | undefined): void {
  if (!(name in savedKnobs)) savedKnobs[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

export const KNOB_NAMES = [
  VERIFY_SUITE_TIMEOUT_ENV,
  "PI_ENSEMBLE_VERIFY_TIMEOUT_MS",
  "PI_ENSEMBLE_VERIFY_SMOKE_TIMEOUT_MS",
  "PI_ENSEMBLE_VERIFY_GATE_REUSE",
  "PI_ENSEMBLE_SMOKE",
];

/** Undo what the cases did to the environment, and clear the scratch tree. */
export function tearDown(): void {
  for (const name of Object.keys(savedKnobs)) setKnob(name, savedKnobs[name]);
  rmSync(scratch, { recursive: true, force: true });
}

/** A worktree git will report a tree for: a repo with one committed file. */
export function makeWorktree(name: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), `wt-2799-${name}-`));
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
  smokeTimeoutMs = 60_000,
): Promise<{ failures: string[]; notes: string[] }> {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "wt-2799-smoke-"));
  mkdirSync(path.join(repoRoot, ".pi"), { recursive: true });
  writeFileSync(path.join(repoRoot, ".pi", "smoke-cmd"), `${cmd}\n`);
  const gateFailures: string[] = [];
  const notes: string[] = [];
  await runSmokeGate(execp, repoRoot, [worktree], gateFailures, notes);
  return { failures: gateFailures, notes };
}

export { readFileSync };

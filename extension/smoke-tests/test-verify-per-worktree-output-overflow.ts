#!/usr/bin/env bun
/**
 * #2799 — the develop gate must not kill a suite for being chatty, and must
 * never call an output overflow a timeout.
 *
 * Two gates ran the project's command with a 4 MiB `maxBuffer` (`execp` →
 * `shellExecp` → `execTree`). Past that bound the executor SIGTERMed the
 * process group, kept the HEAD of the stream, stamped `killed: true`, and
 * `formatExecError` answered `if (e.killed) return timeoutMsg` — so a run that
 * printed 5 MiB and exited 0 parked as `verify-timeout:develop` naming
 * `PI_ENSEMBLE_VERIFY_SUITE_TIMEOUT_MS`, a knob that had nothing to do with it
 * (this repository's own offline suite prints ~5.5 M characters, and the loop
 * replays every capture at the end, so a GREEN run was killed near its end).
 *
 * The executor now drains past its bound when a caller opts in: the child is
 * left running, both streams keep being read, the retained copy keeps a head
 * and a tail under the bound, and the verdict comes from the exit code. The
 * failure text for an overflow names the stream and the byte limit under its
 * own `[verify-output-overflow]` label, and `verifyCapFor` routes it to the
 * `verify-env:<step>` family — never `verify-timeout` (no wall was reached)
 * and never `verify-failed` (which would spend a corrective developer round on
 * a run that reached no verdict).
 *
 * Every case drives the REAL executor with a real child (`node -e` printer) —
 * a stub could answer the formatting cases but not the one that matters: only
 * the executor knows when its own bound breaks.
 *
 *   A  a 5 MiB stdout run that exits 0 PASSES the per-worktree develop gate
 *   B  a 5 MiB stdout run that exits 0 PASSES the product-smoke gate
 *   C  a 5 MiB run that exits 1 keeps its LAST line in the failure text, says
 *      nothing about a timeout or its knob, and caps as a normal red
 *   D  the same on stderr
 *   E  a real hang keeps today's timeout text byte for byte and still kills
 *   F  the non-drain overflow shape (`killed`, `overflow`, `timedOutKill:
 *      false`) formats as the overflow sentence, not the timeout one, and caps
 *      `verify-env:develop`
 *   G  a mutant: restore `if (e.killed) return timeoutMsg` in a scratch copy
 *      and F goes red (so F genuinely pins that arm, not a string constant)
 *
 * Run:
 *   cd extension && bun run smoke-tests/test-verify-per-worktree-output-overflow.ts
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { shellExecp } from "../src/work-driver-verify-shell.ts";
import {
  // #2799 — not exported by the source yet: the test pins the label the
  // overflow sentence must lead with, and asserts it against the formatter.
  VERIFY_TIMEOUT_LABEL,
  formatExecError,
  isTimedOutKill,
  verifyCapFor,
  verifyTimeoutFailure,
} from "../src/work-driver-verify-develop-helpers.ts";
import { runSmokeGate } from "../src/work-driver-verify-develop-gates.ts";
import { runPerWorktreeVerify } from "../src/work-driver-verify-per-worktree.ts";
import { VERIFY_SUITE_TIMEOUT_ENV } from "../src/work-driver-verify-budget.ts";
import { execp } from "../src/work-driver-verify.ts";
import type { CycleContext, DriverContext } from "../src/work-driver-context.ts";
import { initialState, type WorkState } from "../src/workflow-state.ts";

let failures = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failures += 1;
  }
}

/** Past the 4 MiB bound both gates used, small enough to print in a second. */
const FLOOD = 5 * 1024 * 1024;
/**
 * The printer writes in chunks and pauses between them, so the executor's own
 * bound provably breaks: an instantaneous 5 MiB write can be reaped before the
 * data handler ever runs (the child exits and the promise settles first), and a
 * case that never reaches the overflow path proves nothing about it.
 */
const CHUNKS = 40;
const CHUNK = Math.ceil(FLOOD / CHUNKS);
/** Distinctive so a test can prove which line survived, not just that some did. */
const FAIL_LINE = "FAILED: AC9-flood.test.ts - the assertion at line 42 did not hold";
/** What the overflow sentence must lead with (#2799); asserted, not imported,
 *  so this file runs (red) before the constant exists in the source. */
const OVERFLOW_LABEL = "[verify-output-overflow]";

/** One child, one stream, one verdict: the printer every case below runs. */
function printer(stream: "stdout" | "stderr", code: number, lastLine?: string): string {
  const w = stream === "stdout" ? "process.stdout" : "process.stderr";
  const tail = lastLine === undefined ? "" : `${w}.write("\\n${lastLine}\\n");`;
  return (
    `node -e 'let n=0;const t=setInterval(()=>{` +
    `${w}.write("x".repeat(${CHUNK}));` +
    `if(++n===${CHUNKS}){clearInterval(t);${tail}process.exit(${code})}},1)'`
  );
}

const scratch = mkdtempSync(path.join(tmpdir(), "wt-2799-"));
const savedKnobs: Record<string, string | undefined> = {};
const KNOBS = [
  VERIFY_SUITE_TIMEOUT_ENV,
  "PI_ENSEMBLE_VERIFY_TIMEOUT_MS",
  "PI_ENSEMBLE_VERIFY_SMOKE_TIMEOUT_MS",
  "PI_ENSEMBLE_VERIFY_GATE_REUSE",
  "PI_ENSEMBLE_SMOKE",
];
function setKnob(name: string, value: string | undefined): void {
  if (!(name in savedKnobs)) savedKnobs[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** A worktree git will report a tree for: a repo with one committed file. */
function makeWorktree(name: string): string {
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
async function perWorktreeGate(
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
async function smokeGate(
  cmd: string,
  worktree: string,
  smokeTimeoutMs = 60_000,
): Promise<{ failures: string[]; notes: string[] }> {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "wt-2799-smoke-"));
  mkdirSync(path.join(repoRoot, ".pi"), { recursive: true });
  writeFileSync(path.join(repoRoot, ".pi", "smoke-cmd"), `${cmd}\n`);
  const failures: string[] = [];
  const notes: string[] = [];
  await runSmokeGate(execp, repoRoot, [worktree], failures, notes);
  return { failures, notes };
}

await main();
rmSync(scratch, { recursive: true, force: true });
for (const name of Object.keys(savedKnobs)) setKnob(name, savedKnobs[name]);
console.log(
  failures === 0
    ? "\nAll #2799 develop-gate output-overflow checks passed"
    : `\n${failures} #2799 develop-gate output-overflow check(s) failed`,
);
process.exit(failures === 0 ? 0 : 1);

async function main(): Promise<void> {
  const worktree = makeWorktree("base");

  // ── A: the per-worktree develop gate tolerates a chatty green ──────────
  {
    const t0 = Date.now();
    const r = await perWorktreeGate(printer("stdout", 0), worktree);
    assert(
      r.failures.length === 0,
      `A: a 5 MiB stdout run that exits 0 passes the per-worktree gate (${r.failures[0]?.slice(0, 160) ?? "no failure"})`,
    );
    assert(
      Date.now() - t0 < 30_000,
      `A: the flooding run finished in seconds (${Date.now() - t0} ms)`,
    );
  }

  // ── B: the smoke gate tolerates a chatty green ────────────────────────
  {
    const r = await smokeGate(printer("stdout", 0), worktree);
    assert(
      r.failures.length === 0,
      `B: a 5 MiB stdout run that exits 0 passes the smoke gate (${r.failures[0]?.slice(0, 160) ?? "no failure"})`,
    );
  }

  // ── C: a chatty RED keeps the failing line, and says nothing about time ─
  {
    const r = await perWorktreeGate(printer("stdout", 1, FAIL_LINE), worktree);
    const text = r.failures.join("\n");
    assert(r.failures.length === 1, "C: the run produced one failure");
    assert(
      text.includes(FAIL_LINE),
      `C: the failure text still carries the LAST line of the run (${text.slice(-200)})`,
    );
    assert(
      !text.includes(VERIFY_TIMEOUT_LABEL),
      `C: an output overflow is not reported as a timeout (${text.slice(0, 200)})`,
    );
    assert(
      !text.includes(VERIFY_SUITE_TIMEOUT_ENV),
      "C: an output overflow names no time knob",
    );
    // A normal red still caps as a red: the overflow mark must not steal the
    // cap from a run that reached a verdict.
    assert(
      verifyCapFor("develop", [text]) === "verify-failed:develop",
      `C: a chatty red still caps verify-failed:develop (got ${verifyCapFor("develop", [text])})`,
    );
  }

  // ── D: the same on stderr ──────────────────────────────────────────────
  {
    const r = await perWorktreeGate(printer("stderr", 1, FAIL_LINE), worktree);
    const text = r.failures.join("\n");
    assert(
      text.includes(FAIL_LINE) && !text.includes(VERIFY_TIMEOUT_LABEL),
      `D: a 5 MiB stderr run that exits 1 keeps its last line and is not a timeout (${text.slice(-200)})`,
    );
  }

  // ── E: a real hang keeps today's timeout text, byte for byte ───────────
  {
    setKnob(VERIFY_SUITE_TIMEOUT_ENV, "200");
    const HANG = "sleep 30";
    // The exact string the seam produced before this change, composed from the
    // same builder the seam calls, with no hang clause (a fake with no tree).
    const expected = verifyTimeoutFailure(HANG, `in ${worktree}`, 200);
    const r = await perWorktreeGate(HANG, worktree, 200);
    const text = r.failures.join("\n");
    assert(
      text.includes(expected),
      `E: a run killed at its bound keeps its timeout sentence verbatim (${text.slice(0, 220)})`,
    );
    assert(
      isTimedOutKill({ killed: true, timedOutKill: true }) === true,
      "E: a wall-clock kill is still a timeout kill",
    );
    assert(
      verifyCapFor("develop", [text]) === "verify-timeout:develop",
      `E: a hung gate still caps verify-timeout:develop (got ${verifyCapFor("develop", [text])})`,
    );
    setKnob(VERIFY_SUITE_TIMEOUT_ENV, undefined);
  }

  // ── F: the non-drain overflow shape formats as an overflow ─────────────
  {
    // The shape test-exec-tree-kill.ts pins for a caller that does NOT opt in:
    // killed by the output bound, `timedOutKill: false`, the stream named.
    const overflowErr = Object.assign(new Error("stdout maxBuffer length exceeded"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      killed: true,
      timedOutKill: false,
      overflow: "stdout",
      stdout: "x".repeat(100),
      stderr: "",
    });
    const timeoutMsg = verifyTimeoutFailure("sh gate.sh", "in /wt/a", 600_000);
    const msg = formatExecError(
      overflowErr,
      timeoutMsg,
      "verify command `sh gate.sh` failed in /wt/a",
    );
    assert(
      msg.startsWith(OVERFLOW_LABEL),
      `F: a non-drain overflow formats as the overflow sentence (${msg.slice(0, 120)})`,
    );
    assert(
      msg.includes("stdout"),
      "F: the overflow sentence names the stream that overflowed",
    );
    assert(
      /\d+(\.\d+)? ?(MiB|KiB|MB|KB|bytes)/.test(msg),
      `F: the overflow sentence names the byte limit (${msg.slice(0, 200)})`,
    );
    assert(
      !msg.includes(timeoutMsg) && !msg.includes(VERIFY_TIMEOUT_LABEL),
      "F: the timeout sentence is not returned for an overflow",
    );
    assert(
      !msg.includes(VERIFY_SUITE_TIMEOUT_ENV) && !/timeout/i.test(msg),
      "F: the overflow sentence never points at a time knob",
    );
    assert(
      verifyCapFor("develop", [msg]) === "verify-env:develop",
      `F: an overflow caps verify-env:develop, not a time cap or a verdict (got ${verifyCapFor("develop", [msg])})`,
    );
    // The drain-mode rejection is the same story through the same formatter.
    const drained = Object.assign(new Error("Command failed: sh gate.sh"), {
      code: 1,
      killed: false,
      overflow: "stderr",
      overflowBytes: 7_000_000,
      stdout: "",
      stderr: "y".repeat(100),
    });
    const drainedMsg = formatExecError(
      drained,
      timeoutMsg,
      "verify command `sh gate.sh` failed in /wt/a",
    );
    assert(
      drainedMsg.startsWith(OVERFLOW_LABEL) && drainedMsg.includes("stderr"),
      `F: a drained overflow rejection also formats as the overflow sentence (${drainedMsg.slice(0, 120)})`,
    );
    assert(
      verifyCapFor("develop", [drainedMsg]) === "verify-env:develop",
      "F: a drained overflow caps verify-env:develop too",
    );
  }

  // ── G: the mutant — restore `if (e.killed) return timeoutMsg` ──────────
  {
    const src = "../src/work-driver-verify-develop-helpers.ts";
    const abs = new URL(src, import.meta.url);
    const original = readFileSync(abs, "utf8");
    const arm = "  if (e.killed) return timeoutMsg;\n";
    // The mutant is anchored on the arm the source actually carries today, so
    // a hand-typed copy cannot silently mutate nothing (the TOOLCHAIN_UNSOUND_-
    // CAP_ARM precedent).
    assert(
      !original.includes(arm),
      "G: the pinned arm is absent from the source today (the fix landed)",
    );
    const mutantDir = path.join(scratch, "mutant");
    mkdirSync(mutantDir, { recursive: true });
    const mutantPath = path.join(mutantDir, "work-driver-verify-develop-helpers.ts");
    const anchor = "  const detail = suffix ?? e.message?.slice(0, 300) ?? \"\";";
    assert(
      original.includes(anchor),
      "G: the anchor the mutant inserts above exists in the source",
    );
    const mutated = original.replace(anchor, `${arm}${anchor}`);
    assert(mutated !== original, "G: the mutant differs from the source");
    writeFileSync(mutantPath, mutated);
    // The mutant is observed RED: the same overflow error the case above
    // formatted as an overflow sentence comes back as the timeout sentence.
    const overflowErr = Object.assign(new Error("stdout maxBuffer length exceeded"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      killed: true,
      timedOutKill: false,
      overflow: "stdout",
      stdout: "x".repeat(100),
      stderr: "",
    });
    const timeoutMsg = verifyTimeoutFailure("sh gate.sh", "in /wt/a", 600_000);
    const { formatExecError: mutantFormat } = (await import(
      `file://${mutantPath}`
    )) as typeof import("../src/work-driver-verify-develop-helpers.ts");
    const mutantMsg = mutantFormat(
      overflowErr,
      timeoutMsg,
      "verify command `sh gate.sh` failed in /wt/a",
    );
    assert(
      mutantMsg === timeoutMsg,
      `G: with the arm restored the overflow is reported as a timeout again (${mutantMsg.slice(0, 120)})`,
    );
    // And the restored arm really is the difference the case above pins: the
    // real formatter and the mutant's disagree on the SAME input.
    assert(
      formatExecError(overflowErr, timeoutMsg, "verify command `sh gate.sh` failed in /wt/a") !==
        mutantMsg,
      "G: the shipped formatter and the mutant disagree on identical input",
    );
    rmSync(mutantDir, { recursive: true, force: true });
  }

  // ── The executor's own drain shape, through the real shell executor ────
  {
    const r = await shellExecp(printer("stdout", 0), {
      cwd: scratch,
      maxBuffer: 1024 * 1024,
      drainOverflow: true,
    } as Parameters<typeof shellExecp>[1]);
    assert(
      r.stdout.length > 0 && r.stdout.length < 4 * 1024 * 1024,
      `executor: a drained stdout resolves and stays under the bound (${r.stdout.length} chars)`,
    );
    assert(
      /^x+/.test(r.stdout) && /x+$/.test(r.stdout),
      "executor: the retained copy carries both the head and the tail",
    );
    assert(
      r.stdout.includes("omitted") && r.stdout.includes(`${FLOOD}`),
      `executor: the stream says how many bytes it omitted (${r.stdout.slice(1000, 1300)})`,
    );
  }
}

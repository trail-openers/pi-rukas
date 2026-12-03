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
import {
  overflowMarker,
  OVERFLOW_HEAD_BYTES,
  OVERFLOW_TAIL_BYTES,
  type StreamBound,
} from "../src/exec-tree.ts";
import { shellExecp } from "../src/work-driver-verify-shell.ts";
import {
  // #2799 — not exported by the source yet: the test pins the label the
  // overflow sentence must lead with, and asserts it against the formatter.
  VERIFY_GATE_MAX_BUFFER,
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

/**
 * Past the bound the gates pass — which is the drain budget itself, not the 4 MiB
 * the gates used before #2799 — and small enough to print in a second. Derived
 * from the constant rather than hardcoded: a flood that no longer exceeds the
 * bound would quietly stop exercising the overflow path, and a case that never
 * reaches it proves nothing about it.
 */
const FLOOD = VERIFY_GATE_MAX_BUFFER + 64 * 1024;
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
  // `msg` outlives the block: case G's mutation control compares the shipped
  // formatter's answer with the mutant's on the SAME string.
  let msg = "";
  {
    // The shape test-exec-tree-kill.ts pins for a caller that does NOT opt in:
    // killed by the output bound, `timedOutKill: false`, the stream named.
    const overflowErr = Object.assign(new Error("stdout maxBuffer length exceeded"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      killed: true,
      timedOutKill: false,
      overflow: "stdout",
      cmd: "sh gate.sh",
      stdout: "x".repeat(100),
      stderr: "",
    });
    const timeoutMsg = verifyTimeoutFailure("sh gate.sh", "in /wt/a", 600_000);
    msg = formatExecError(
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
      cmd: "sh gate.sh",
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

  // ── G: the mutant — put `if (e.killed) return timeoutMsg` back ───────
  //
  // Case F pins a behaviour, and a behaviour can be pinned by a test that
  // would also pass on a formatter that never had the bug. This is the mutation
  // control: the shipped file gets the deleted arm put BACK, loads as a fresh
  // module, and must answer the overflow error with the timeout sentence it
  // answered before #2799 and cap it as a timeout. The file is then restored and
  // a byte compare proves the restore — a mutant left behind would be a worse
  // bug than the one it proves (the test-toolchain-canary-1879-park.ts precedent).
  {
    const file = path.join(
      new URL("..", import.meta.url).pathname,
      "src",
      "work-driver-verify-develop-helpers.ts",
    );
    const original = readFileSync(file, "utf8");
    // The arm the fix deleted, anchored on the line it sat above, so the
    // mutant is the shipped file with pre-#2799 behaviour put back and nothing
    // else. Byte-compare assertions below prove the edit is exactly this.
    const ARM = "  if (e.killed) return timeoutMsg;\n";
    const anchor = '  const detail = suffix ?? e.message?.slice(0, 300) ?? "";';
    assert(!original.includes(ARM), "G: the deleted arm is absent from the source today");
    assert(original.includes(anchor), "G: the arm's anchor line exists, so the mutant has a target");
    const mutated = original
      .replace(anchor, ARM + anchor)
      // The overflow arm is deleted FOR THIS MUTANT: while it stands it answers
      // before the restored `killed` arm can be reached, and a mutant that is
      // indistinguishable from the shipped module proves nothing.
      .replace(
        "  if (e.overflow !== undefined) {\n    const msg = verifyOutputOverflowFailure(\n      e.cmd ?? \"\",\n      overflowWhere(failMsg),\n      e.overflow,\n      maxBufferBytes,\n    );\n    return suffix ? `${msg}\\n${suffix}` : msg;\n  }\n",
        "",
      );
    assert(
      !mutated.includes("verifyOutputOverflowFailure(") ||
        mutated.includes("export function verifyOutputOverflowFailure"),
      "G: the mutant's formatter no longer asks about the output bound",
    );
    assert(mutated.includes(ARM), "G: the mutant carries the pre-#2799 `killed` arm");
    assert(mutated !== original, "G: the mutant differs from the source (byte compare)");
    const overflowErr = Object.assign(new Error("stdout maxBuffer length exceeded"), {
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      killed: true,
      timedOutKill: false,
      overflow: "stdout",
      cmd: "sh gate.sh",
      stdout: "x".repeat(100),
      stderr: "",
    });
    const timeoutMsg = verifyTimeoutFailure("sh gate.sh", "in /wt/a", 600_000);
    const CAP_ARM =
      '  if (failures.some(isVerifyOutputOverflowFailure)) return `verify-env:${step}`;\n';
    assert(
      original.includes(CAP_ARM),
      "G: the cap arm the fix added exists, so deleting it is a real mutation",
    );
    try {
      // One mutant carries all three edits: the formatter's overflow arm is
      // deleted so the restored `killed` arm is reachable, and the cap router's
      // arm is deleted so the sentence it produces loses its routing.
      writeFileSync(file, mutated.replace(CAP_ARM, ""));
      const mod = (await import(
        `../src/work-driver-verify-develop-helpers.ts?mutant=${Date.now().toString(36)}`
      )) as typeof import("../src/work-driver-verify-develop-helpers.ts");
      const mutantMsg = mod.formatExecError(
        overflowErr,
        timeoutMsg,
        "verify command `sh gate.sh` failed in /wt/a",
      );
      assert(
        mutantMsg === timeoutMsg,
        `G: MUTANT RED — with the arm back the overflow is a timeout again (${mutantMsg.slice(0, 90)})`,
      );
      assert(
        mod.verifyCapFor("develop", [msg]) === "verify-failed:develop",
        `G: MUTANT RED — and with the cap arm deleted an overflow earns a corrective round (got ${mod.verifyCapFor("develop", [msg])})`,
      );
      assert(
        msg !== timeoutMsg,
        "G: the shipped formatter disagrees with the mutant on identical input",
      );
    } finally {
      writeFileSync(file, original);
      assert(
        readFileSync(file, "utf8") === original,
        "G: the mutation is fully restored — the source on disk is the honest one",
      );
    }
    assert(
      formatExecError(overflowErr, timeoutMsg, "verify command `sh gate.sh` failed in /wt/a") ===
        msg,
      "G: after the restore the shipped formatter still answers the overflow correctly",
    );
  }

  // ── The executor's own drain shape, through the real shell executor ────
  {
    // A bound BELOW the gates' 4 MiB, named here rather than inherited: what
    // this asserts is the shape of a drained stream — head, an elision notice
    // naming the bytes dropped, tail — so the numbers below are the executor's
    // retention maths, not the gates' budget (cases A–D use that one).
    // The bound is the gates' own: what this asserts is the shape of a drained
    // stream at the budget the product actually runs under, so a change to the
    // drain budget moves the flood with it instead of leaving the case testing a
    // size nothing uses.
    const bound = VERIFY_GATE_MAX_BUFFER;
    const chunks = 60;
    // Just past the bound, printed in chunks: enough to cross it and prove the
    // middle was dropped, without printing megabytes the assertions never read.
    const size = Math.ceil((bound + 64 * 1024) / chunks) + 1;
    const written = size * chunks;
    // Read the executor's OWN counts rather than recomputing the ring from this
    // test's chunk arithmetic: the head is frozen at whatever the pump had kept
    // when a chunk crossed the bound, which depends on how the pipes happened to
    // chunk the output, and a test that guessed it would assert the wrong number
    // on a different machine.
    const pumps: StreamBound[] = [];
    const flood =
      `node -e 'let n=0;const t=setInterval(()=>{process.stdout.write("x".repeat(${size}));` +
      `if(++n===${chunks}){clearInterval(t);process.exit(0)}},1)'`;
    const r = await shellExecp(flood, {
      cwd: scratch,
      maxBuffer: bound,
      drainOverflow: true,
      observeStreamBound: (b: StreamBound) => pumps.push(b),
    } as Parameters<typeof shellExecp>[1]);
    assert(pumps.length === 2, "executor: both stream pumps are observable");
    // stdout is pumps[0] — the executor builds its stdout pump first — and the
    // assertion says so: a test that measured the stderr pump would report a
    // retention shape this run never had.
    const [pump, stderrPump] = pumps;
    assert(
      pump.total() === written && stderrPump.total() === 0,
      `executor: pumps[0] is the stdout pump (stdout ${pump.total()} of ${written}, stderr ${stderrPump.total()})`,
    );
    // The pump's own counts are the only numbers this can assert against: how a
    // flood lands in chunks depends on the pipe, so anything recomputed from this
    // test's print size would be the wrong number on another machine. The drain
    // budget is quoted from the executor, never from a literal here — a test that
    // hardens its own print size into a bound is a test that pins one size of flood
    // and goes quiet when the budget moves.
    assert(
      size * chunks > OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES,
      `executor: this flood really is past the drain budget (${size * chunks} written vs the ${OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES} a drained run may keep)`,
    );
    assert(
      pump.overflowed(),
      "executor: the pump recorded the stream crossing its bound",
    );
    // The elision notice is read out of the string the caller received, not rebuilt
    // from the pump's count: a rebuilt marker matches whatever this file computed,
    // so only a count PARSED from the caller's own text shows the caller was told
    // what was dropped. The notice is padded with newlines, so it is located by
    // bracketed open and close and compared with a copy of its own shape.
    const noticeOpen = "[verify-output-overflow] ";
    const noticeClose = " omitted between the head and the tail of this stream";
    const noticeAt = r.stdout.indexOf(noticeOpen);
    const noticeTail =
      noticeAt < 0 ? -1 : r.stdout.indexOf(noticeClose, noticeAt + noticeOpen.length);
    const noticeText =
      noticeAt < 0 || noticeTail < 0
        ? ""
        : r.stdout.slice(noticeAt, noticeTail + noticeClose.length);
    const parsedOmitted = Number(/: ([0-9]+) byte/.exec(noticeText)?.[1]);
    // The notice the pump's own count would produce: identity with what the caller
    // received is the assertion, so neither a missing notice nor a stale count passes.
    const expectedNotice = overflowMarker("stdout", pump.omitted());
    // Bytes the notice adds to the caller's string. The pump counts bytes as the
    // child's output arrives and the stream is decoded to UTF-8 on the way here;
    // every case in this file is ASCII, where the two measures agree, and that
    // agreement is what lets the arithmetic below be asserted at all.
    const asciiOnly = !/[^	-]/.test(r.stdout);
    // The notice occupies one newline-delimited line where the middle was dropped,
    // so the bytes it adds to the caller's string are the line plus the newline that
    // closes it — that newline is part of the insertion, not output the child wrote.
    // The notice is inserted between two runs of the child's own output, so it is
    // padded on BOTH sides by newlines of its own — one it shares with the byte that
    // ended the head, one that opens the tail. Only one of them can be attributed to
    // the head, so both belong to the notice for accounting purposes.
    const noticeBytes = noticeText.length + 2;
    const retained = r.stdout.length - noticeBytes;
    assert(
      asciiOnly,
      "executor: the flood stayed ASCII, so the pump's byte counts and the caller's string measure the same thing",
    );
    assert(
      noticeText.length > 0 &&
        r.stdout.lastIndexOf(noticeOpen) === noticeAt &&
        noticeText === expectedNotice.trim() &&
        pump.omitted() > 0 &&
        parsedOmitted === pump.omitted(),
      `executor: the stream names the bytes it dropped (parsed ${parsedOmitted}, pump ${pump.omitted()}, of ${written} written)`,
    );
    assert(
      // The caller holds exactly what the ring kept, and the ring kept the run minus
      // exactly what it says it dropped. Each equality is named, so a failure points
      // at where the bytes went missing rather than only saying that they did.
      retained === pump.text().length &&
        pump.text().length === pump.keptBytes() &&
        pump.keptBytes() === pump.total() - pump.omitted(),
      `executor: the retained copy is the run minus exactly what the notice says was dropped (caller ${r.stdout.length} - notice ${noticeBytes} = ${retained}; ring ${pump.text().length} = kept ${pump.keptBytes()}; total ${pump.total()} - omitted ${pump.omitted()})`,
    );
    assert(
      retained <= OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES,
      `executor: a drained run never keeps more than head + tail (${retained} of the ${OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES} it may keep)`,
    );
    assert(
      pump.headBytes() === OVERFLOW_HEAD_BYTES,
      `executor: the head is retained at its budget whatever the chunk size (${pump.headBytes()} of ${OVERFLOW_HEAD_BYTES})`,
    );
    assert(
      retained - pump.headBytes() <= OVERFLOW_TAIL_BYTES,
      `executor: what sits past the head is bounded by the tail budget (${retained - pump.headBytes()} of ${OVERFLOW_TAIL_BYTES})`,
    );
    assert(
      /^x+/.test(r.stdout) && /x+$/.test(r.stdout),
      "executor: the retained copy carries both the head and the tail",
    );

    // A caller that does NOT opt in is untouched, byte for byte: the same flood
    // under the same bound is still the executor's old overflow rejection.
    const notDrained = await shellExecp(flood, {
      cwd: scratch,
      maxBuffer: bound,
    } as Parameters<typeof shellExecp>[1]).then(
      () => undefined,
      (e: Error & { code?: unknown; killed?: boolean; overflow?: string }) => e,
    );
    assert(
      notDrained?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" &&
        notDrained.killed === true &&
        notDrained.overflow === "stdout",
      `executor: a caller that does not opt in keeps the overflow kill (${String(notDrained?.code)})`,
    );
  }
}

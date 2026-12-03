#!/usr/bin/env bun
/**
 * #2799 (cases F, G and the executor's own retention) — what a run past its output
 * bound SAYS, and what it COSTS the cycle.
 *
 * An overflow is not a timeout: it names the stream and the byte limit under its
 * own `[verify-output-overflow]` label and caps `verify-env:<step>` — not
 * `verify-timeout` (no wall was reached) and not `verify-failed` (which would spend
 * a corrective developer round on a run that judged nothing) — and never points at
 * a time knob.
 *
 * Case G is the mutation control that proves those assertions are pinned to the
 * formatter's arms rather than to a string constant: it puts the deleted
 * `if (e.killed) return timeoutMsg` arm back in the SHIPPED file, loads it as a fresh
 * module, requires the same input to come back as a timeout and a corrective round,
 * then restores the file and proves the restore by byte compare.
 *
 * Run:
 *   cd extension && bun smoke-tests/test-verify-per-worktree-output-overflow-report.ts
 */

import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  OVERFLOW_HEAD_BYTES,
  OVERFLOW_TAIL_BYTES,
  type StreamBound,
  overflowMarker,
} from "../src/exec-tree.ts";
import { VERIFY_SUITE_TIMEOUT_ENV } from "../src/work-driver-verify-budget.ts";
import {
  VERIFY_GATE_MAX_BUFFER,
  VERIFY_TIMEOUT_LABEL,
  formatExecError,
  isTimedOutKill,
  verifyCapFor,
  verifyTimeoutFailure,
} from "../src/work-driver-verify-develop-helpers.ts";
import { shellExecp } from "../src/work-driver-verify-shell.ts";
import {
  assert,
  OVERFLOW_LABEL,
  failedCount,
  makeWorktree,
  readFileSync,
  scratch,
  tearDown,
} from "./lib/verify-overflow-harness.ts";

async function main(): Promise<void> {
  // Case F formats it once; case G compares the shipped formatter with the mutant on
  // that SAME string, so it outlives F’s block.
  let msg = "";

  // ── F: the non-drain overflow shape formats as an overflow ─────────────
  // `msg` outlives the block: case G's mutation control compares the shipped
  // formatter's answer with the mutant's on the SAME string.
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
    msg = formatExecError(overflowErr, timeoutMsg, "verify command `sh gate.sh` failed in /wt/a");
    assert(
      msg.startsWith(OVERFLOW_LABEL),
      `F: a non-drain overflow formats as the overflow sentence (${msg.slice(0, 120)})`,
    );
    assert(msg.includes("stdout"), "F: the overflow sentence names the stream that overflowed");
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
    assert(
      original.includes(anchor),
      "G: the arm's anchor line exists, so the mutant has a target",
    );
    const mutated = original
      .replace(anchor, ARM + anchor)
      // The overflow arm is deleted FOR THIS MUTANT: while it stands it answers
      // before the restored `killed` arm can be reached, and a mutant that is
      // indistinguishable from the shipped module proves nothing.
      .replace(
        '  if (e.overflow !== undefined) {\n    const msg = verifyOutputOverflowFailure(\n      e.cmd ?? "",\n      overflowWhere(failMsg),\n      e.overflow,\n      maxBufferBytes,\n    );\n    return suffix ? `${msg}\\n${suffix}` : msg;\n  }\n',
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
      "  if (failures.some(isVerifyOutputOverflowFailure)) return `verify-env:${step}`;\n";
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
    assert(pump.overflowed(), "executor: the pump recorded the stream crossing its bound");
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
    // A regex literal, not a RegExp over a string literal: \\u0001 in a string is
    // already the control character, and a control character inside a character class
    // is what the source has to avoid, not what it can carry through.
    const printableOnly = /^[\t\n\r\x20-\x7e]*$/;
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
      printableOnly.test(r.stdout),
      "executor: the flood stayed printable ASCII, so the pump's byte counts and the caller's string measure the same thing",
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

await main();
tearDown();
const failures = failedCount();
console.log(
  failures === 0
    ? "\nAll output-overflow reporting checks passed"
    : `\n${failures} output-overflow reporting checks failed`,
);
process.exit(failures === 0 ? 0 : 1);

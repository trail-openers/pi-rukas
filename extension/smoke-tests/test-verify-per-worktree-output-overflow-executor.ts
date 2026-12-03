#!/usr/bin/env bun
/**
 * #2799 (executor) — the pump's own arithmetic, and the two shapes the bound produces.
 *
 * Every case here injects a SMALL `maxBuffer` rather than flooding multi-megabytes:
 * what is pinned is the ring's arithmetic — head at its budget, tail bounded, the
 * omitted count equal to what the caller did not get — and none of that depends on the
 * size of the run. `observeStreamBound` hands the test the executor's OWN pumps, so a
 * count is read from the object that recorded it rather than re-derived from this
 * file's chunk arithmetic, which the pipe would contradict on another machine.
 *
 * Run:
 *   cd extension && bun smoke-tests/test-verify-per-worktree-output-overflow-executor.ts
 */

import {
  OVERFLOW_HEAD_BYTES,
  OVERFLOW_TAIL_BYTES,
  type StreamBound,
  overflowMarker,
} from "../src/exec-tree.ts";
import { shellExecp } from "../src/work-driver-verify-shell.ts";
import {
  ELISION_TAG,
  OVERFLOW_LABEL,
  assert,
  failedCount,
  floodChunks,
  scratch,
  tearDown,
} from "./lib/verify-overflow-harness.ts";

/** The executor, with the pumps it built handed back to this file. */
async function run(
  cmd: string,
  opts: { maxBuffer: number; drain: boolean; timeout?: number },
): Promise<{
  ok?: { stdout: string; stderr: string };
  err?: Error & {
    code?: number | string | null;
    killed?: boolean;
    timedOutKill?: boolean;
    overflow?: string;
    overflowBytes?: number;
    outputTruncated?: { stream: "stdout" | "stderr"; omitted: number };
    treePid?: number;
    stdout?: string;
    stderr?: string;
  };
  pumps: StreamBound[];
}> {
  const pumps: StreamBound[] = [];
  const opts2 = {
    cwd: scratch,
    maxBuffer: opts.maxBuffer,
    drainOverflow: opts.drain,
    ...(opts.timeout === undefined ? {} : { timeout: opts.timeout }),
    observeStreamBound: (b: StreamBound) => pumps.push(b),
  } as Parameters<typeof shellExecp>[1];
  const r = await shellExecp(cmd, opts2).then(
    (ok) => ({ ok }),
    (err: Error) => ({ err: err as never }),
  );
  return "ok" in r ? { ok: r.ok, pumps } : { err: r.err, pumps };
}

/**
 * Printable ASCII only, so the pump's counts and the caller's string measure one
 * thing — checked as a code-point range scan rather than a regex over the whole
 * stream. A quantified regex pinned to `$` on a multi-megabyte string built by the
 * executor's own ring costs seconds per megabyte here, where the same expression on
 * an equal-length literal costs milliseconds; a scan over the retained copy says the
 * same thing at the cost of a pass over the bytes.
 */
function printableOnly(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (!(c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126))) return false;
  }
  return true;
}

/** The retained copy is one repeated character, so head and tail are length checks. */
const FLOOD_CHAR = "x";

async function main(): Promise<void> {
  // ── 1. a drained run keeps head + tail, names the middle, and resolves on exit 0 ──
  {
    // The drain budgets themselves: the ring gives up a middle only once the copy
    // cannot hold head + tail, so a case that wants to see an elision has to overflow
    // THAT, not merely the trip wire. A run past the trip wire but inside its budgets is
    // quoted whole — case 6 pins that shape.
    const bound = OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES;
    // Thirty writes of 120 KB: the first fill the head budget and the rest drive the
    // tail ring's eviction, which is the elision shape the case quotes. Every chunk has
    // to stay smaller than the head budget, or the head is clipped rather than held.
    const f = floodChunks(120_000, 30, 0);
    const written = f.written;
    assert(written > bound, `1: the fixture really is past the bound (${written} > ${bound})`);
    const r = await run(f.cmd, { maxBuffer: bound, drain: true });
    assert(r.ok !== undefined, `1: a drained run that exits 0 resolves (${r.err?.message})`);
    const [pump, stderrPump] = r.pumps;
    // stdout is pumps[0] — the executor builds its stdout pump first — and the
    // assertion says so, because a test that measured the wrong pump would report a
    // retention shape this run never had.
    assert(
      r.pumps.length === 2 && pump.total() === written && stderrPump.total() === 0,
      `1: pumps[0] is the stdout pump (${r.pumps.length} pumps; stdout ${pump?.total()} of ${written}, stderr ${stderrPump?.total()})`,
    );
    assert(pump.overflowed(), "1: the pump recorded the run crossing its bound");
    assert(
      printableOnly(r.ok?.stdout ?? ""),
      "1: the flood stayed printable ASCII, so the counts and the string agree",
    );
    // The notice is read out of the string the caller RECEIVED, not rebuilt from the
    // pump's count: a rebuilt marker matches whatever this file computed, so only a
    // count parsed from the caller's own text shows the caller was told.
    const text = r.ok?.stdout ?? "";
    const at = text.indexOf(ELISION_TAG);
    const notice = at < 0 ? "" : text.slice(text.lastIndexOf("\n", at) + 1, text.indexOf("\n", at));
    const parsed = Number(/: ([0-9]+) character\(s\)/.exec(notice)?.[1]);
    assert(
      at >= 0 &&
        parsed === pump.omitted() &&
        parsed > 0 &&
        notice === overflowMarker("stdout", pump.omitted()).trim(),
      `1: the stream names the characters it dropped (parsed ${parsed}, pump ${pump.omitted()}, of ${written} written)`,
    );
    assert(
      !text.includes(OVERFLOW_LABEL),
      "1: the in-stream notice never uses the routing label",
    );
    // The bytes the notice adds to the caller's string: the line, plus the newlines that
    // separate it from the head and the tail on either side of it.
    const retained = text.length - (notice.length + 2);
    assert(
      retained === pump.text().length &&
        pump.text().length === pump.keptBytes() &&
        pump.keptBytes() === pump.total() - pump.omitted(),
      `1: the retained copy is the run minus exactly what the notice says was dropped (caller ${text.length} - notice ${notice.length + 2} = ${retained}; ring ${pump.text().length} = kept ${pump.keptBytes()}; total ${pump.total()} - omitted ${pump.omitted()})`,
    );
    // The head and the tail of the retained copy, read at their own ends rather than
    // matched over the whole stream (see {@link printableOnly}). The elision marker is
    // spliced between them, so the copy is cut into its two retained halves and each
    // end is checked on its own bytes: the front of the head and the back of the tail.
    const markerAt = text.indexOf(ELISION_TAG);
    const head = text.slice(0, markerAt < 0 ? text.length : text.lastIndexOf("\n", markerAt));
    const tail = markerAt < 0 ? text : text.slice(text.indexOf("\n", markerAt) + 1);
    assert(
      head.startsWith(FLOOD_CHAR.repeat(64)) &&
        tail.endsWith(FLOOD_CHAR.repeat(64)) &&
        head.length >= 64 &&
        tail.length >= 64,
      `1: the retained copy carries both the head and the tail (head ${head.length} chars of ${FLOOD_CHAR}, tail ${tail.length} chars of ${FLOOD_CHAR})`,
    );
  }

  // ── 2. the drain budgets are the executor's, and a drained copy never exceeds them ─
  //
  // A flood past the gate-level bound, at the retention the gates actually run under.
  // One child, and the assertions are the ring's promises: head at its budget whatever
  // the chunk size, the tail bounded, nothing held past head + tail.
  {
    const f = floodChunks(120_000, 30, 0);
    const written = f.written;
    assert(
      written > OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES,
      `2: the fixture is past the drain budget (${written})`,
    );
    const r = await run(f.cmd, {
      // The gates' bound is head + tail; a run past it is the case the drain exists for.
      maxBuffer: OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES,
      drain: true,
    });
    const [pump] = r.pumps;
    assert(r.ok !== undefined, `2: the gate-sized flood resolves (${r.err?.message})`);
    assert(
      pump.total() === written,
      `2: the pump counted every character the child wrote (${pump.total()} of ${written})`,
    );
    assert(
      pump.headBytes() === OVERFLOW_HEAD_BYTES,
      `2: the head is retained at its budget whatever the chunk size (${pump.headBytes()} of ${OVERFLOW_HEAD_BYTES})`,
    );
    assert(
      pump.keptBytes() - pump.headBytes() <= OVERFLOW_TAIL_BYTES,
      `2: what sits past the head is bounded by the tail budget (${pump.keptBytes() - pump.headBytes()} of ${OVERFLOW_TAIL_BYTES})`,
    );
    assert(
      pump.keptBytes() <= OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES,
      `2: a drained run never keeps more than head + tail (${pump.keptBytes()} of ${OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES})`,
    );
  }

  // ── 3. a drained RED rejects with its REAL exit code and the elision record ──
  //
  // The binding revision: a drained non-zero exit is an ordinary failure. `code` is the
  // child's, `killed` is false, and `overflow` is NOT stamped — the lean classifiers
  // read that field before the exit code, and a drained red stamped that way would be
  // read as infrastructure.
  {
    const bound = OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES;
    const f = floodChunks(120_000, 30, 3);
    assert(f.written > bound, `3: the fixture is past the bound (${f.written})`);
    const r = await run(f.cmd, { maxBuffer: bound, drain: true });
    assert(r.err !== undefined, "3: a drained run that exits 3 rejects");
    assert(r.err?.code === 3, `3: the rejection carries the child's real exit code (${String(r.err?.code)})`);
    assert(r.err?.killed === false, `3: a drained run was not killed (killed=${String(r.err?.killed)})`);
    assert(
      r.err?.timedOutKill === false,
      `3: a drained run is not a timeout kill (timedOutKill=${String(r.err?.timedOutKill)})`,
    );
    assert(
      r.err?.overflow === undefined,
      `3: a drained run stamps NO overflow field (${String(r.err?.overflow)})`,
    );
    assert(
      r.err?.overflowBytes === undefined,
      `3: a drained run stamps no overflowBytes (${String(r.err?.overflowBytes)})`,
    );
    assert(
      r.err?.treePid === undefined,
      `3: a drained run reports no gate pid, so no caller builds a hang report from it`,
    );
    assert(
      r.err?.outputTruncated?.stream === "stdout" && r.err.outputTruncated.omitted > 0,
      `3: the elision is recorded separately (${JSON.stringify(r.err?.outputTruncated)})`,
    );
    assert(
      typeof r.err?.stdout === "string" && (r.err?.stderr ?? "") !== undefined,
      "3: the rejection still carries both streams",
    );
  }

  // ── 4. a drained run that hits its wall clock is a TIMEOUT, chatty or not ──
  //
  // The row the fix wave asked for: a child that floods past the bound AND runs past a
  // short bound is reported with the timeout text and a hang report, not as chatty.
  // `isTimedOutKill` returns false the moment `overflow` is set, and a hang whose wall
  // clock crossed the bound would have lost its report — and the operator's only clue —
  // if the drained run carried that field.
  {
    const bound = 200_000;
    // 20 chunks at 1 ms is ~20 ms of printing; 40 ms of bound is comfortably past that
    // and comfortably short of a second, so the case costs a few tens of milliseconds
    // rather than guessing at load.
    // The chunks have to stay smaller than the ring they are supposed to overflow. A
    // single write bigger than tail + 1 is CLIPPED to its own newest bytes rather than
    // evicting anything, so a five-chunk flood of 600 KB each totals less than the bound
    // on its own and reports no elision at all — and the run finishes before a 40 ms
    // bound expires. Thirty writes of 120 KB outlast that bound and overflow the tail.
    const f = floodChunks(120_000, 30, 0);
    const r = await run(f.cmd, {
      maxBuffer: bound,
      drain: true,
      timeout: 40,
    });
    assert(
      (r.err?.stdout?.length ?? 0) < f.written,
      `4: the child had not finished printing when its bound expired (${r.err?.stdout?.length} of ${f.written} kept)`,
    );
    assert(r.err !== undefined, "4: the hung run rejects");
    assert(
      r.err?.timedOutKill === true,
      `4: a drained run that hit its wall clock IS a timeout kill (timedOutKill=${String(r.err?.timedOutKill)})`,
    );
    assert(r.err?.killed === true, `4: the hung run was killed (killed=${String(r.err?.killed)})`);
    assert(
      r.err?.overflow === undefined,
      `4: a hang that also crossed the bound still names no overflow (${String(r.err?.overflow)})`,
    );
    assert(
      typeof r.err?.treePid === "number" && r.err.treePid > 0,
      `4: the hung run reports the group it killed, so the hang report has a tree (${String(r.err?.treePid)})`,
    );
  }

  // ── 5. a caller that does NOT opt in keeps the kill and the exact bound copy ──
  {
    const bound = 200_000;
    const f = floodChunks(10_001, 20, 0);
    const written = f.written;
    assert(written > bound, `5: the fixture is past the bound (${written})`);
    const r = await run(f.cmd, { maxBuffer: bound, drain: false });
    assert(
      r.err?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      `5: a caller that does not opt in keeps the overflow kill (${String(r.err?.code)})`,
    );
    assert(r.err?.killed === true, "5: the chatty child was still killed");
    assert(r.err?.overflow === "stdout", `5: the kill names the stream (${String(r.err?.overflow)})`);
    assert(
      typeof r.err?.overflowBytes === "number" && r.err.overflowBytes >= written,
      `5: the kill reports the stream's true size (${String(r.err?.overflowBytes)} of ${written})`,
    );
    assert(
      r.err?.outputTruncated === undefined,
      "5: a killed run carries no drained elision record",
    );
    assert(
      r.err?.stdout?.length === bound,
      `5: the retained copy is exactly maxBuffer characters (${String(r.err?.stdout?.length)} of ${bound})`,
    );
    assert(
      !drained(r.err?.stdout ?? ""),
      "5: a killed run's stream carries no elision notice — its copy is what it kept",
    );
  }

  // ── 6. exactly at the bound is not an overflow, for either shape ──
  {
    const bound = 200_000;
    // One chunk, exactly the bound: the shape that made a run the caller could read
    // whole look like a flood if the trip wire asked the wrong quantity.
    const cmd = `node -e 'process.stdout.write("x".repeat(${bound}))'`;
    const drained = await run(cmd, { maxBuffer: bound, drain: true });
    assert(
      drained.ok !== undefined && drained.ok.stdout.length === bound,
      `6: a drained run of exactly the bound resolves whole (${drained.err?.message})`,
    );
    assert(
      !(drained.ok?.stdout ?? "").includes(ELISION_TAG),
      "6: a run quoted complete carries no elision notice",
    );
    assert(
      drained.pumps[0].omitted() === 0,
      `6: nothing was dropped (${drained.pumps[0].omitted()})`,
    );
    const killed = await run(cmd, { maxBuffer: bound, drain: false });
    assert(
      killed.ok !== undefined,
      `6: a non-draining run of exactly the bound is not killed (${killed.err?.message})`,
    );
  }

  // ── 7. stdout wins the naming when both streams flood ──
  //
  // The stream in the message and the count it describes come off ONE pump, so the
  // sentence cannot name a stream whose bytes it is not quoting.
  {
    const bound = OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES;
    const size = 120_000;
    const rounds = 30;
    // Each round writes the same number of characters to BOTH streams, so the two
    // pump totals are the child's own `rounds` and `rounds - 1` — the last chunk can
    // still be in the pipe when a child that exits straight from its timer is reaped,
    // and only the child knows how many rounds it printed. Both streams are past
    // head + tail, so both have a middle to give up and stdout's is the one the
    // rejection names: the only shape in which an elision is nameable (see case 1).
    const cmd =
      `node -e 'let n=0;const t=setInterval(()=>{process.stdout.write("x".repeat(${size}));` +
      `process.stderr.write("e".repeat(${size}));if(++n===${rounds}){clearInterval(t);process.exit(1)}},1)'`;
    const r = await run(cmd, { maxBuffer: bound, drain: true });
    assert(r.err !== undefined, "7: the two-stream flood that exits 1 rejects");
    assert(
      r.err?.outputTruncated?.stream === "stdout",
      `7: stdout is named first, as the executor builds its pumps (${JSON.stringify(r.err?.outputTruncated)})`,
    );
    const out = r.pumps.find((p) => p.stream === "stdout");
    const err = r.pumps.find((p) => p.stream === "stderr");
    assert(
      out !== undefined &&
        err !== undefined &&
        out.total() === rounds * size &&
        err.total() >= (rounds - 1) * size &&
        err.total() <= rounds * size &&
        out.omitted() > 0 &&
        err.omitted() > 0,
      `7: both pumps flooded their own stream (${rounds} rounds of ${size} written; stdout ${out?.total()} omitted ${out?.omitted()}, stderr ${err?.total()} omitted ${err?.omitted()})`,
    );
  }
}

/** True when a retained stream carries the in-stream elision notice. */
function drained(text: string): boolean {
  return text.includes(ELISION_TAG);
}

await main();
tearDown();
const failures = failedCount();
console.log(
  failures === 0
    ? "\nAll output-overflow executor checks passed"
    : `\n${failures} output-overflow executor checks failed`,
);
process.exit(failures === 0 ? 0 : 1);

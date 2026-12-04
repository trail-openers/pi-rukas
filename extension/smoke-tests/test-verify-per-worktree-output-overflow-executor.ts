#!/usr/bin/env bun
/**
 * #2799 (executor) — the pump's own arithmetic, and the two shapes the bound produces.
 *
 * Every case here injects a SMALL `maxBuffer` rather than flooding multi-megabytes:
 * what is pinned is the ring's arithmetic — head at its budget, tail bounded, the
 * omitted count equal to what the caller did not get — and none of that depends on the
 * size of the run. `observeStreamBound` hands the test the executor's OWN pumps, so a
 * count is read from the object that recorded it rather than re-derived from this
 * file's chunk arithmetic, which the pipe would contradict on another machine. The
 * cases that pin a pump's total therefore write synchronously (`floodSync`): a
 * timer-paced flood can lose its last chunk to a child that exits before the pipe
 * drains, and a count that depends on that is a count that flakes.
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
  floodSync,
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
    // Thirty synchronous writes of 120 KB: the first fill the head budget and the rest
    // drive the tail ring's eviction, which is the elision shape the case quotes. Every
    // chunk has to stay smaller than the head budget, or the head is clipped rather than
    // held. The writes are synchronous because this case pins the pump's total to the
    // child's arithmetic — see {@link floodSync}.
    const f = floodSync(120_000, 30, 0);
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
    const f = floodSync(120_000, 30, 0);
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
    // The fixture sits many chunks past head + tail, not just past it. Eviction is
    // whole-chunk, so whether a middle exists at all is decided by the margin over the
    // retention budget: a fixture one chunk clear of it has been seen retained WHOLE on
    // a loaded host — one coalesced pipe read lands the last two chunks as one event,
    // the ring never passes head + tail, and `outputTruncated` is absent. That is the
    // verdict of this case (an elided stream must be recorded), so the margin is a
    // correctness margin, not slack.
    const f = floodSync(116_929, 40, 3);
    assert(
      f.written > bound + 10 * 116_929,
      `3: the fixture is many chunks past the bound (${f.written} > ${bound})`,
    );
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
    //
    // This is the one flood in the file that stays TIMER-PACED (see
    // {@link floodChunks}): the case asserts the wall clock stopped the child, so the
    // print has to be slow enough to still be running at 40 ms. Measured: the same
    // fixture written synchronously clears 3.6 MB inside the bound about a third of the
    // time on a loaded host and resolves instead of being killed, while the paced form is
    // killed every run. It is also why no count here is pinned to the child's total —
    // the whole point is that the run was cut short.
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

  // ── 7. per-stream elision: stderr alone, then stdout winning the naming ──
  //
  // Two shapes of the same contract: the stream in the record and the count it
  // describes come off ONE pump, so neither can name a stream whose bytes it is not
  // quoting. Both children write the SAME fixed number of characters to each stream
  // they flood, so the total each pump must account for is known before the run.
  //
  // What the case pins is that accounting, not the size of the elided middle. A
  // drained pump counts every character it received before any retention, so
  // `total()` is exact and `kept + omitted` is the run; the middle itself is given up
  // WHOLE CHUNK, so its size is a whole number of the kernel's pipe fragments and the
  // same fixed write reaches the pump in different-sized pieces as the pipe drains.
  // The fixture therefore sits many chunks past head + tail — the count that decides
  // whether there is a middle at all has to be past every fragment that could be
  // coalesced into one read, which is why the chunk count here is generous.
  {
    const bound = OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES;
    const size = 116_929;
    const chunks = 40;
    // Past the trip wire AND many chunks past the retention budget. Eviction is
    // whole-chunk, so whether a middle exists at all is decided by the margin over head
    // + tail: a fixture one chunk clear of it has been seen retained WHOLE on a loaded
    // host, because one coalesced pipe read lands the last two chunks as a single event
    // and the ring never passes its budget. The margin is a correctness margin here.
    const written = floodSync(size, chunks, 1).written;
    assert(
      written === size * chunks && written > bound + 10 * size,
      `7: the fixture sits many chunks past head + tail (${written} = ${size} * ${chunks} > ${bound} + ${10 * size})`,
    );
    // stderr's flood is the same synchronous write on the other descriptor, so both
    // streams are flooded by identical arithmetic and one `written` covers both.
    const loop = (fd: number, char: string): string =>
      `for(let i=0;i<${chunks};i++){fs.writeSync(${fd},"${char}".repeat(${size}));}`;
    const stderrFlood = `node -e 'const fs=require("fs");${loop(2, "e")}process.exit(1)'`;
    const bothFlood = `node -e 'const fs=require("fs");${loop(1, "x")}${loop(2, "e")}process.exit(1)'`;
    // Everything one pump must report for a flooded stream, read against the child's
    // own total: the whole run counted, the copy inside head + tail, the tail past the
    // head inside its budget, a middle actually given up, and the two numbers adding
    // back up to the run. The size of that middle is NOT pinned — it is a whole number
    // of the kernel's pipe fragments, and the same fixed write reaches the pump in
    // different-sized pieces as the pipe drains.
    const pumpAccounted = (b: StreamBound | undefined, total: number): boolean =>
      b !== undefined &&
      b.total() === total &&
      b.keptBytes() <= bound &&
      b.keptBytes() - b.headBytes() <= OVERFLOW_TAIL_BYTES &&
      b.omitted() > 0 &&
      b.keptBytes() + b.omitted() === b.total();

    // 7a. only stderr floods: the record names stderr, and stdout stays whole.
    const only = await run(stderrFlood, { maxBuffer: bound, drain: true });
    assert(only.err !== undefined, "7a: the stderr-only flood that exits 1 rejects");
    assert(
      only.err?.outputTruncated?.stream === "stderr",
      `7a: a run whose stderr alone flooded records stderr (${JSON.stringify(only.err?.outputTruncated)})`,
    );
    const onlyOut = only.pumps.find((p) => p.stream === "stdout");
    const onlyErr = only.pumps.find((p) => p.stream === "stderr");
    assert(
      pumpAccounted(onlyErr, written) &&
        onlyOut !== undefined &&
        onlyOut.total() === 0 &&
        onlyOut.omitted() === 0,
      `7a: the elision is stderr's own, and stdout has none (${written} written to stderr; stdout ${onlyOut?.total()} omitted ${onlyOut?.omitted()}, stderr ${onlyErr?.total()} kept ${onlyErr?.keptBytes()} omitted ${onlyErr?.omitted()})`,
    );

    // 7b. both flood: stdout wins the naming, and each pump reports on its own
    // stream. The child wrote the same fixed total to both, and each pump still
    // describes only the stream it read.
    const both = await run(bothFlood, { maxBuffer: bound, drain: true });
    assert(both.err !== undefined, "7b: the two-stream flood that exits 1 rejects");
    assert(
      both.err?.outputTruncated?.stream === "stdout",
      `7b: stdout is named first, as the executor builds its pumps (${JSON.stringify(both.err?.outputTruncated)})`,
    );
    const out = both.pumps.find((p) => p.stream === "stdout");
    const err = both.pumps.find((p) => p.stream === "stderr");
    assert(
      pumpAccounted(out, written) && pumpAccounted(err, written),
      `7b: both pumps flooded their own stream (${written} written each; stdout ${out?.total()} kept ${out?.keptBytes()} omitted ${out?.omitted()}, stderr ${err?.total()} kept ${err?.keptBytes()} omitted ${err?.omitted()})`,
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

#!/usr/bin/env bun
/**
 * `rpc-oneshot-child` — the BYTES the pump retains: the stdout cap, the bounded newest
 * tail past it, and the two buffers' own bounds.
 *
 * Sibling of `test-rpc-oneshot-child.ts`, which owns the line rule and the run. This
 * file is the other half of the module's contract: what the pump keeps of a stream that
 * outgrows it. The defect it exists for is that once the accumulated stdout passed
 * `ONE_SHOT_MAX_STDOUT_BYTES` the pump returned before scanning the chunk, so it stopped
 * seeing lines entirely: an ANSWERED child never had stdin closed, sat to its caller's
 * bound, and was billed as a timeout with nothing kept. It now drains and scans past the
 * cap and retains a bounded tail of the newest bytes.
 *
 * Rows:
 *   (6) the stdout cap: below it the WHOLE stream is retained (up to the cap itself,
 *       byte-identical) and past it the newest `ONE_SHOT_STDOUT_TAIL_BYTES` are, with the
 *       debug trace that names this arm
 *   (7) the stderr ring's eviction rule, driven with explicit chunks
 *   (8) an answer past the cap still ends the child: in its own chunk, in the chunk that
 *       crosses the cap, at the exact cap boundary, in multibyte text, and never on a
 *       `willRetry` stamp; and an over-cap child that never answers stays the bound's
 *   (9) the bounds themselves: whole-chunk ring granularity, an oversized single read
 *       trimmed to the bound, a sub-cap stream kept whole past the tail bound, and the
 *       line buffer's bound with its two unreadable cases stated as what they are
 *
 * Two cases are unreadable by design and are pinned as such rather than wished away: a
 * final `agent_end` LONGER than the retained tail is cut mid-object, and a final
 * `agent_end` GLUED behind a newline-free run longer than the tail bound is retained but
 * never becomes a line, because the line buffer holds at most one bound of the unflushed
 * remainder. Both leave stdin open, so the caller's bound ends the child — the first
 * reads as `no-answer`, the second as a timeout with its tail kept.
 *
 * The past-cap volume is built ONCE and shared by every arm that needs only its shape
 * (`pastCapPump`); the arms that pin where the cap falls size their own stream. Rows are
 * driven with `PassThrough` streams, so these are assertions about bytes, not about when
 * a real pipe splits a read — which is why the caller suites do not key on the same
 * granularity.
 */

import {
  ONE_SHOT_MAX_STDOUT_BYTES,
  ONE_SHOT_STDOUT_TAIL_BYTES,
  attachAgentEndStdinClose,
  runOneShotChild,
} from "../src/rpc-oneshot-child.ts";
import { STDERR_TAIL_BYTES, createStderrAppend } from "../src/spawn-support.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { agentEnd, drain, fakeChild } from "./lib/rpc-oneshot-child-fixture.ts";
import { fillerLine, pastCapPump, writeChunksOf } from "./lib/rpc-oneshot-volume.ts";

const { assert, failures } = makeAssert();

// The volume a resumed session really arrives in: many reads, not one giant write — a
// pipe hands the parent the child's stream in ~64 KiB reads, so the ring's eviction
// granularity (6) and (9) pin is a granularity of CHUNKS, and every byte total asserted
// below is a multiple of it.
const CHUNK_BYTES = 64 * 1024;
const CHUNKS_PAST_CAP = Math.ceil(ONE_SHOT_MAX_STDOUT_BYTES / CHUNK_BYTES) + 1;

// ── (6) THE STDOUT CAP: WHOLE BELOW IT, A BOUNDED NEWEST TAIL PAST IT ──────
{
  const shared = await pastCapPump(CHUNK_BYTES, CHUNKS_PAST_CAP);

  assert(
    shared.pump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES,
    `(6) the cap is measured on every byte the child wrote, past the retained bound (${String(shared.pump.stdoutSize())} seen)`,
  );
  const kept = Buffer.byteLength(shared.pump.rawStdout(), "utf8");
  assert(
    kept > 0 && kept <= ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES,
    `(6) a stream past its cap keeps a bounded tail of the newest bytes rather than nothing or the whole stream (${String(kept)} kept of ${String(shared.pump.stdoutSize())} seen)`,
  );
  assert(
    kept <= ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES &&
      kept > ONE_SHOT_STDOUT_TAIL_BYTES - CHUNK_BYTES,
    `(6) and the ring stopped at the bound to whole-chunk granularity, not at half a chunk or twice the bound (${String(kept)} kept for a ${String(ONE_SHOT_STDOUT_TAIL_BYTES)}-byte bound at ${String(CHUNK_BYTES)}-byte granularity)`,
  );
  assert(
    shared.pump.rawStdout().endsWith(shared.newest()),
    `(6) the tail runs to the newest byte the child wrote (${JSON.stringify(shared.pump.rawStdout().slice(0, 8))})`,
  );
  assert(
    !shared.pump.rawStdout().includes(shared.oldest()),
    `(6) and the oldest chunk is the one evicted (${JSON.stringify(shared.pump.rawStdout().slice(0, 8))})`,
  );

  // Below the cap the pump gives up NOTHING: a stream the caller can still read
  // whole must reach its reader byte for byte, so the ring does not begin until
  // the cap has been passed. Arrived in reads the size a pipe actually hands over,
  // and padded to the cap exactly, so the assertion is about the cap and not about
  // how many lines happened to fit under it.
  const whole = fakeChild();
  const wholePump = attachAgentEndStdinClose(whole.child);
  writeChunksOf(whole.out, ONE_SHOT_MAX_STDOUT_BYTES, CHUNK_BYTES, 0x6e);
  await drain();
  assert(
    wholePump.stdoutSize() === ONE_SHOT_MAX_STDOUT_BYTES &&
      Buffer.byteLength(wholePump.rawStdout(), "utf8") === ONE_SHOT_MAX_STDOUT_BYTES,
    `(6) a stream up to the cap is retained in full, not clipped to the smaller tail bound (${String(Buffer.byteLength(wholePump.rawStdout(), "utf8"))} kept of ${String(wholePump.stdoutSize())} seen, cap ${String(ONE_SHOT_MAX_STDOUT_BYTES)})`,
  );

  // One byte past that same stream and the ring engages: the two arms together are
  // where the cap sits, and each is the other's control.
  const justOver = fakeChild();
  const justOverPump = attachAgentEndStdinClose(justOver.child);
  writeChunksOf(justOver.out, ONE_SHOT_MAX_STDOUT_BYTES + 1, CHUNK_BYTES, 0x6e);
  await drain();
  assert(
    justOverPump.stdoutSize() === ONE_SHOT_MAX_STDOUT_BYTES + 1 &&
      Buffer.byteLength(justOverPump.rawStdout(), "utf8") < ONE_SHOT_MAX_STDOUT_BYTES,
    `(6) one byte past the cap and the ring engages, so the arm above is the cap's edge and not a coincidence (${String(Buffer.byteLength(justOverPump.rawStdout(), "utf8"))} kept of ${String(justOverPump.stdoutSize())} seen)`,
  );

  // The trace is the operator's only sign of this arm — without `PI_ENSEMBLE_DEBUG`
  // a past-cap child is indistinguishable from a provider hang, so what it says is
  // part of the contract, not decoration.
  const traced = fakeChild();
  const captured: string[] = [];
  const realWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    captured.push(chunk.toString());
    return true;
  }) as typeof process.stderr.write;
  try {
    await withEnv({ PI_ENSEMBLE_DEBUG: "1" }, async () => {
      const tracedPump = attachAgentEndStdinClose(traced.child);
      for (let written = 0; written < ONE_SHOT_MAX_STDOUT_BYTES + CHUNK_BYTES; ) {
        traced.out.write(Buffer.from(fillerLine(CHUNK_BYTES, written), "utf8"));
        written += CHUNK_BYTES;
      }
      await drain();
      assert(
        tracedPump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES,
        "(6) precondition: this stream passed the cap",
      );
    });
  } finally {
    process.stderr.write = realWrite;
  }
  const line = captured.find((l) => l.includes("rpc-oneshot-child")) ?? "";
  assert(
    line.includes("passed its cap") && line.includes("bounded tail") && line.includes("retained"),
    `(6) with debug on, the parent says a bounded tail of the newest bytes is retained — and not that the bytes were dropped, which is what the pump no longer does (${JSON.stringify(line)})`,
  );
}

// ── (7) THE STDERR RING EVICTS OLDEST, WHOLE, AND KEEPS THE NEWEST ─────────
{
  // The caller-level suites cannot pin this: which lines a real child's stderr keeps
  // depends on how Node splits the pipe into reads (`createStderrAppend` evicts whole
  // chunks and never drops the newest), so a caller row keyed on surviving line
  // numbers flakes with the runner's load. Fed explicit chunks, the same rule is
  // fully determined — so it is pinned here, once, at the ring the three one-shot
  // callers read their `stderrTail` from.
  const CHUNKS = 100;
  const CHUNK_BYTES = 1024;
  const append = createStderrAppend();
  const chunk = (i: number): string => `${String(i).padStart(4, "0")}`.padEnd(CHUNK_BYTES, "x");
  for (let i = 0; i < CHUNKS; i += 1) append(chunk(i));
  const kept = append.toString();
  const keptChunks = Math.ceil(STDERR_TAIL_BYTES / CHUNK_BYTES);
  assert(
    kept.length <= STDERR_TAIL_BYTES,
    `(7) the tail never passes the bound (${String(kept.length)} kept of ${String(CHUNKS * CHUNK_BYTES)} appended)`,
  );
  assert(
    kept.startsWith(chunk(CHUNKS - keptChunks)) && kept.endsWith(chunk(CHUNKS - 1)),
    `(7) the ring keeps the NEWEST chunks and runs to the last one written (${JSON.stringify(kept.slice(0, 8))})`,
  );
  assert(
    !kept.includes(chunk(0)) && !kept.includes(chunk(1)),
    "(7) and the oldest chunks are the ones dropped — a ring that kept the head would report a healthy child's opening lines instead of its death",
  );
  assert(
    kept.length === keptChunks * CHUNK_BYTES,
    `(7) eviction stops at the newest chunk, which is never dropped even past the bound (${String(kept.length)} kept for a ${String(STDERR_TAIL_BYTES)}-byte bound)`,
  );
}

// ── (8) AN ANSWER PAST THE CAP STILL ENDS THE CHILD ─────────────────────────
{
  // The field shape this pump exists for: a resumed session replays its tool
  // results into several rpc events each, so its stream passes the cap long before
  // the final `agent_end`. Dropping the bytes there also stopped the line scan, so
  // stdin never closed and an ANSWERED child sat to the caller's bound and was
  // billed as a timeout with nothing kept.
  const shared = await pastCapPump(CHUNK_BYTES, CHUNKS_PAST_CAP);
  const answer = `${agentEnd("the late answer")}\n`;

  shared.child.out.write(answer);
  await drain();
  assert(
    shared.pump.answered() === true && shared.child.stdinEnded() === true,
    `(8) an agent_end past the cap closes stdin — the observable pair the caller's early end rests on (answered=${String(shared.pump.answered())}, stdinEnded=${String(shared.child.stdinEnded())})`,
  );
  const kept = shared.pump.rawStdout();
  assert(
    Buffer.byteLength(kept, "utf8") <= ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES,
    `(8) the kept bytes stay bounded past the cap (${String(Buffer.byteLength(kept, "utf8"))} kept of ${String(shared.pump.stdoutSize())} seen)`,
  );
  assert(
    kept.endsWith(answer),
    `(8) the newest bytes are the ones retained, so the reader still finds the last agent_end (${JSON.stringify(kept.slice(-24))})`,
  );
  assert(
    !kept.includes(shared.oldest().slice(0, 512)),
    `(8) the oldest chunk is the one evicted, not the newest (${JSON.stringify(kept.slice(0, 16))})`,
  );

  // The same chunk that crosses the cap can carry the answer: the pump's own line
  // buffer must survive the eviction, or the answer lands in the chunk that clears
  // the retained bytes and stdin never closes.
  const straddling = Buffer.from(
    `${fillerLine(CHUNK_BYTES, 0)}${agentEnd("crossed the cap")}\n`,
    "utf8",
  );
  const s = fakeChild();
  const sump = attachAgentEndStdinClose(s.child);
  for (let seen = 0; seen < ONE_SHOT_MAX_STDOUT_BYTES - straddling.length; ) {
    s.out.write(Buffer.from(fillerLine(CHUNK_BYTES, seen), "utf8"));
    seen += CHUNK_BYTES;
  }
  await drain();
  s.out.write(straddling);
  await drain();
  assert(
    sump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      sump.answered() === true &&
      s.stdinEnded() === true,
    `(8) an agent_end in the SAME chunk that crosses the cap still closes stdin (${String(sump.stdoutSize())} seen, answered=${String(sump.answered())})`,
  );

  // And the answer can be SPLIT across the chunk that crosses the cap.
  const line = `${agentEnd("split across the cap")}\n`;
  const head = Buffer.from(line.slice(0, 40), "utf8");
  const p = fakeChild();
  const pump2 = attachAgentEndStdinClose(p.child);
  for (let seen = 0; seen < ONE_SHOT_MAX_STDOUT_BYTES - head.length; ) {
    p.out.write(Buffer.from(fillerLine(CHUNK_BYTES, seen), "utf8"));
    seen += CHUNK_BYTES;
  }
  await drain();
  p.out.write(head);
  await drain();
  assert(pump2.answered() === false, "(8) precondition: a partial agent_end line is not an answer");
  p.out.write(Buffer.from(line.slice(40), "utf8"));
  await drain();
  assert(
    pump2.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      pump2.answered() === true &&
      p.stdinEnded() === true,
    `(8) an agent_end SPLIT across two chunks whose second crosses the cap still closes stdin (${String(pump2.stdoutSize())} seen, answered=${String(pump2.answered())})`,
  );

  // Where the cap falls, to the byte. A stream of filler up to just under the cap,
  // and the chunk that carries `stdoutSize()` to EXACTLY the cap IS the final
  // `agent_end`: the pump's overflow test is `>`, so a `>=` there loses the answer
  // sitting on the boundary. One byte further is the same arm past the cap. Both sit
  // far under `MAX * 2`, so they are the rows that say the close is gated on the line
  // and on nothing else.
  const capHead = Buffer.from('{"type":"message_update","p":"', "utf8");
  const capTail = Buffer.from('"}\n', "utf8");
  const capEdge = async (extra: number): Promise<{ seen: number; closed: boolean }> => {
    const e = fakeChild();
    const epump = attachAgentEndStdinClose(e.child);
    const answer = Buffer.from(`${agentEnd("at the cap")}\n`, "utf8");
    const fillerBytes = ONE_SHOT_MAX_STDOUT_BYTES + extra - answer.length;
    const filler = Buffer.concat([
      capHead,
      Buffer.alloc(fillerBytes - capHead.length - capTail.length, 0x6b),
      capTail,
    ]);
    e.out.write(filler);
    e.out.write(answer);
    await drain();
    return { seen: epump.stdoutSize(), closed: e.stdinEnded() };
  };
  const atCap = await capEdge(0);
  assert(
    atCap.seen === ONE_SHOT_MAX_STDOUT_BYTES && atCap.closed === true,
    `(8) the chunk that carries the stream to EXACTLY the cap, and holds the final agent_end, closes stdin (${String(atCap.seen)} seen, stdinEnded=${String(atCap.closed)})`,
  );
  const pastCapByte = await capEdge(1);
  assert(
    pastCapByte.seen === ONE_SHOT_MAX_STDOUT_BYTES + 1 && pastCapByte.closed === true,
    `(8) one byte further and the same answer still closes stdin — the cap is a retaining rule, not a gate on the close (${String(pastCapByte.seen)} seen, stdinEnded=${String(pastCapByte.closed)})`,
  );

  // A multibyte answer PAST the cap, arriving as its own terminated line. The pump
  // decodes each read on its own, so this is the shape the caller of a resumed session
  // actually gives it — pi writes a whole line — and it is the arm that would break if
  // the byte-level ring ever cut a retained stream mid-character into the reader.
  const mbLine = Buffer.from(`${agentEnd("ünïcödé answer ✓✓✓")}\n`, "utf8");
  const mb = fakeChild();
  const mbPump = attachAgentEndStdinClose(mb.child);
  const mbPadBytes = ONE_SHOT_MAX_STDOUT_BYTES + 1 - mbLine.length;
  writeChunksOf(mb.out, mbPadBytes, CHUNK_BYTES, 0x6b);
  await drain();
  mb.out.write(Buffer.from("\n", "utf8"));
  mb.out.write(mbLine);
  await drain();
  assert(
    mbPump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      mbPump.answered() === true &&
      mb.stdinEnded() === true,
    `(8) a multibyte agent_end past the cap still closes stdin (${String(mbPump.stdoutSize())} seen, answered=${String(mbPump.answered())})`,
  );

  // Past the cap in multibyte text, the retained bytes are bounded in BYTES while the
  // ring counts bytes and the line buffer counts characters: read the bound through
  // Buffer.byteLength, because a two-byte character doubles a character count.
  const mbHeavy = fakeChild();
  const mbHeavyPump = attachAgentEndStdinClose(mbHeavy.child);
  for (let seen = 0; seen <= ONE_SHOT_MAX_STDOUT_BYTES; seen += 8000)
    mbHeavy.out.write(Buffer.from("é".repeat(4000), "utf8"));
  await drain();
  assert(
    mbHeavyPump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      Buffer.byteLength(mbHeavyPump.rawStdout(), "utf8") <=
        ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES &&
      mbHeavyPump.rawStdout().length < Buffer.byteLength(mbHeavyPump.rawStdout(), "utf8"),
    `(8) a past-cap stream of multibyte text stays inside the byte bound, which is the tighter one where a character count would not (${String(Buffer.byteLength(mbHeavyPump.rawStdout(), "utf8"))} bytes / ${String(mbHeavyPump.rawStdout().length)} chars kept of ${String(mbHeavyPump.stdoutSize())} seen)`,
  );

  // A retry-stamped agent_end is not the answer past the cap either: the line rule
  // is the single shared one under the cap and over it.
  const r = fakeChild();
  const rump = attachAgentEndStdinClose(r.child);
  for (let seen = 0; seen < CHUNKS_PAST_CAP * CHUNK_BYTES; ) {
    r.out.write(Buffer.from(fillerLine(CHUNK_BYTES, seen), "utf8"));
    seen += CHUNK_BYTES;
  }
  await drain();
  r.out.write(`${JSON.stringify({ type: "agent_end", willRetry: true })}\n`);
  await drain();
  assert(
    rump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      rump.answered() === false &&
      r.stdinEnded() === false,
    `(8) an agent_end stamped willRetry past the cap is not final — closing there kills pi's own retry (${String(rump.stdoutSize())} seen, answered=${String(rump.answered())})`,
  );

  // Under the tail bound the stream is handed back byte for byte: the ring must not
  // touch a stream it has no reason to evict from.
  const n = fakeChild();
  const nump = attachAgentEndStdinClose(n.child);
  const wholeStream = "prose with no agent_end at all";
  n.out.write(wholeStream);
  await drain();
  assert(
    nump.rawStdout() === wholeStream,
    `(8) a stream under the tail bound is byte-identical to what the child wrote (${JSON.stringify(nump.rawStdout())})`,
  );

  // The timeout arm the fix must not soften: past the cap, never answering, the
  // caller's bound is still what ends it, and the run still claims no status.
  const h = fakeChild();
  const hangRun = runOneShotChild(h.child, "prompt", async () => ({ timedOut: true }));
  for (let seen = 0; seen < CHUNKS_PAST_CAP * CHUNK_BYTES; ) {
    h.out.write(Buffer.from(fillerLine(CHUNK_BYTES, seen), "utf8"));
    seen += CHUNK_BYTES;
  }
  await drain();
  h.emitExit({ signal: "SIGTERM" });
  const over = await hangRun;
  assert(
    over.timedOut === true &&
      over.exit === undefined &&
      over.rawStdout !== "" &&
      Buffer.byteLength(over.rawStdout, "utf8") <= ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES,
    `(8) an over-cap child that never answers is still the bound's, claims no exit, and keeps a bounded tail (${JSON.stringify({ timedOut: over.timedOut, exit: over.exit, kept: Buffer.byteLength(over.rawStdout, "utf8") })})`,
  );
}

// ── (9) THE BOUNDS THEMSELVES: CHUNK GRANULARITY AND THE LINE BUFFER ────────
{
  const shared = await pastCapPump(CHUNK_BYTES, CHUNKS_PAST_CAP);

  // A single read larger than the retained bound is trimmed to its newest
  // bound-worth: a whole chunk cannot be evicted without emptying the ring, so a
  // ring that kept such a read whole retained unbounded bytes from one child write.
  // One write, deliberately — the trim is the only thing that bounds a stream that
  // arrives in blocks this size.
  const oversized = fakeChild();
  const oversizedPump = attachAgentEndStdinClose(oversized.child);
  oversized.out.write(Buffer.alloc(ONE_SHOT_STDOUT_TAIL_BYTES + 1, 0x61));
  await drain();
  assert(
    oversizedPump.stdoutSize() > ONE_SHOT_STDOUT_TAIL_BYTES &&
      Buffer.byteLength(oversizedPump.rawStdout(), "utf8") === ONE_SHOT_STDOUT_TAIL_BYTES,
    `(9) one read bigger than the bound keeps exactly its newest bound-worth (${String(Buffer.byteLength(oversizedPump.rawStdout(), "utf8"))} kept of ${String(oversizedPump.stdoutSize())} seen)`,
  );

  // The ring is bounded to ONE_SHOT_STDOUT_TAIL_BYTES and eviction is whole-chunk:
  // it stops the moment the kept bytes are back at or under the bound, so what it
  // holds is the newest run of chunks whose total first reaches the bound — never one
  // chunk short of it, which is the off-by-one a `>=` in the evict test gives. Sized by
  // chunk COUNT, so the granularity and not a byte literal is what the assertion reads.
  const keptChunks = Math.round(Buffer.byteLength(shared.pump.rawStdout(), "utf8") / CHUNK_BYTES);
  const boundChunks = ONE_SHOT_STDOUT_TAIL_BYTES / CHUNK_BYTES;
  assert(
    keptChunks === boundChunks || keptChunks === boundChunks + 1,
    `(9) past the cap the ring holds the bound in whole chunks, and holds it — not one chunk fewer (${String(keptChunks)} chunks of ${String(CHUNK_BYTES)} for a ${String(ONE_SHOT_STDOUT_TAIL_BYTES)}-byte bound, ${String(Buffer.byteLength(shared.pump.rawStdout(), "utf8"))} kept)`,
  );

  // And below the cap the ring holds EVERYTHING, even past the tail bound: the arm
  // a ring that evicted at its own bound rather than at the cap would fail. Arrived
  // in many reads and padded to an exact byte count, because "byte-identical" has to
  // mean the whole stream.
  const sub = fakeChild();
  const subPump = attachAgentEndStdinClose(sub.child);
  const subBytes = ONE_SHOT_STDOUT_TAIL_BYTES + 20 * CHUNK_BYTES;
  writeChunksOf(sub.out, subBytes, CHUNK_BYTES, 0x6f);
  await drain();
  assert(
    subPump.stdoutSize() === subBytes &&
      subPump.stdoutSize() > ONE_SHOT_STDOUT_TAIL_BYTES &&
      Buffer.byteLength(subPump.rawStdout(), "utf8") === subBytes,
    `(9) a sub-cap stream is kept whole even past the tail bound — byte-identical (${String(Buffer.byteLength(subPump.rawStdout(), "utf8"))} kept of ${String(subPump.stdoutSize())} seen)`,
  );

  // The line buffer's own bound. What it bounds is the stream's UNTERMINATED remainder
  // — the bytes after the last newline the pump has read — and completed lines leave it
  // through the scanner, so a child that streams with no newline at all cannot grow the
  // parent's scanner buffer past this bound. The slice is a MEMORY bound: a stream that
  // never emits a newline is a stream whose unflushed remainder would otherwise grow with
  // the child, and below the stdout cap the ring has no reason to evict, so the slice is
  // the only thing holding that buffer down. Its observable consequence for the CALLER is
  // the pair below, which the ring's own window produces: the same `agent_end` closes
  // stdin when a newline precedes it (the run's tail is then a completed line the scanner
  // took, and the answer arrives as its own whole line) and does NOT when it is glued
  // behind a run longer than the bound, because the beginning of its line is what the
  // newest-bytes window gave up. The glued arm is the one the bound exists to make
  // honest: it states the second unreadable case rather than pretending the answer lands.
  const endless = fakeChild();
  const endlessPump = attachAgentEndStdinClose(endless.child);
  const runBytes = ONE_SHOT_MAX_STDOUT_BYTES + 1;
  writeChunksOf(endless.out, runBytes, CHUNK_BYTES, 0x62);
  await drain();
  endless.out.write(Buffer.from(`\n${agentEnd("the answer at last")}\n`, "utf8"));
  await drain();
  const endlessKept = Buffer.byteLength(endlessPump.rawStdout(), "utf8");
  assert(
    endlessPump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      endlessPump.answered() === true &&
      endless.stdinEnded() === true &&
      endlessKept <= ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES,
    `(9) a final agent_end behind three bounds of newline-free stream closes stdin once a newline makes it a line of its own, and the run grew the pump no further than the bound plus a chunk (${String(endlessKept)} kept of ${String(endlessPump.stdoutSize())} seen)`,
  );
  const glued = fakeChild();
  const gluedPump = attachAgentEndStdinClose(glued.child);
  writeChunksOf(glued.out, ONE_SHOT_MAX_STDOUT_BYTES + 1, CHUNK_BYTES, 0x63);
  await drain();
  glued.out.write(Buffer.from(`${agentEnd("glued behind the run")}\n`, "utf8"));
  await drain();
  const gluedKept = Buffer.byteLength(gluedPump.rawStdout(), "utf8");
  assert(
    gluedPump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      gluedKept <= ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES &&
      gluedPump.rawStdout().includes('"agent_end"') &&
      gluedPump.answered() === false &&
      glued.stdinEnded() === false,
    `(9) the same agent_end GLUED behind a longer-than-bound newline-free run is retained but never becomes a line, so the caller's bound ends the child with its tail kept (${String(gluedKept)} kept of ${String(gluedPump.stdoutSize())} seen)`,
  );

  // UNREADABLE CASE 1, stated: a final agent_end longer than the retained tail is
  // cut mid-object. The readers `JSON.parse` each line and skip what will not parse,
  // so the child reads as no-answer rather than as a timeout, and the bound is sized
  // so a realistic final line fits inside it.
  const tooBig = fakeChild();
  const tooBigPump = attachAgentEndStdinClose(tooBig.child);
  writeChunksOf(tooBig.out, CHUNKS_PAST_CAP * CHUNK_BYTES, CHUNK_BYTES, 0x6c);
  await drain();
  tooBig.out.write(
    Buffer.from(`${agentEnd("é".repeat(ONE_SHOT_STDOUT_TAIL_BYTES + 1024))}\n`, "utf8"),
  );
  await drain();
  const cut = tooBigPump.rawStdout();
  assert(
    Buffer.byteLength(cut, "utf8") <= ONE_SHOT_STDOUT_TAIL_BYTES + CHUNK_BYTES &&
      !cut.includes('"agent_end"') &&
      tooBigPump.answered() === false &&
      tooBig.stdinEnded() === false,
    `(9) a final agent_end longer than the retained tail is cut mid-object, so it closes nothing and the caller's bound ends the child (${String(Buffer.byteLength(cut, "utf8"))} kept)`,
  );
}

console.log(
  `\nrpc oneshot child stdout bounds ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());

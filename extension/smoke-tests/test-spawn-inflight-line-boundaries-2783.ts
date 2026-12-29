#!/usr/bin/env bun
/**
 * #2783 — the reader's own boundaries: where a line ENDS when the bytes arrive in pieces the
 * dispatcher did not choose, and what the bound may and may not touch.
 *
 * These are the rows that a re-implemented splitter could pass while the real pump failed them, so
 * the child-boundary rows (6), (7) and (11) drive the REAL pump over a REAL child process, and the
 * two rows about the bound (8) and (9) drive the reader over a stream this process owns — the honest
 * shape for a question about where in `handleData` the clip falls, because no real pipe will hand the
 * reader a whole megabyte at once (a megabyte write reaches the parent in blocks, so the line's `\n`
 * is always still to come when the bound has already been passed).
 *
 * Rows (1)-(5) and (10)-(11) of the case live in `test-spawn-inflight-line-separators-2783.ts`,
 * which holds the case's preamble and the same `assert`; the two files are the two questions the one
 * fault raises — what splits a line, and what the bound is allowed to cut.
 *
 *   (6) a chunk boundary INSIDE a multi-byte character is not a fault: the child writes a line in
 *       pieces that cut inside a 4-byte emoji, a 3-byte CJK char and each of U+2028/U+0085, and the
 *       text the handler parsed is byte-identical with no U+FFFD anywhere. This is what a per-chunk
 *       `chunk.toString("utf8")` costs: each half of a torn character becomes the replacement
 *       character, and a decoder that carries a partial sequence across reads is the only reader
 *       that can hand the line over whole.
 *   (6b) a final event of several megabytes, delivered in blocks, still ends the dispatch
 *   (7) a final line with NO trailing newline still reaches the handler, because end-of-stream is
 *       where an unbuffered child's last event lives
 *   (8) the handler receives a CRLF line WITHOUT its `\r` — the parse above only proves the JSON
 *       still parsed, which a `\r` that survived into the line would also have allowed
 *   (9) a TERMINATED line longer than the bound reaches the handler INTACT: the bound is a memory
 *       rule on the un-terminated remainder, so it is never a line-length limit for a line the
 *       child finished. A clip applied before the scan fails this row, because the newest bound-worth
 *       of the line is what gets handed over.
 *
 * No `pi` binary, no model, no network, no forge.
 */

import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { MAX_UNTERMINATED_LINE_CHARS } from "../src/stdout-line-split.ts";
import {
  SEPARATORS,
  agentEndLine,
  driveReaderOverPassThrough,
  driveRealChildPump,
  tick,
  textOf,
  waitForChildExit,
} from "./lib/stdout-line-pump-2783.ts";

const { assert, failures } = makeAssert();

/** How long a healthy row lets its child take to exit; see the sibling file for why this is a bound
 *  and not a wait. */
const CHILD_EXIT_MS = 2000;

// ── (6) A CHUNK BOUNDARY INSIDE A MULTI-BYTE CHARACTER IS NOT A FAULT ───────
{
  // The pump receives its child's stdout as `Buffer` chunks whose boundaries the parent does not
  // choose: a pipe read ends wherever the kernel's buffer ended, which can be the middle of a
  // character. A reader that decodes each chunk on its own (`chunk.toString("utf8")`) turns every
  // such tear into U+FFFD — the character is gone, and an `agent_end` whose text lost a character is
  // a wrong answer delivered as a right one. A stateful decoder is the only thing that can hand the
  // line over whole, and the row drives a REAL child that writes in pieces so the boundary is the
  // stream's, not the test's.
  //
  // Every cut below is a BYTE offset that falls inside a multi-byte sequence: the 4-byte emoji, the
  // 3-byte CJK char, U+2028 (e2 80 a8) and U+0085 (c2 85). The offsets are derived from the encoded
  // bytes of the line the fixture is given, so the row does not depend on how the file is written.
  const text = `a\u{1F600}b\u4F60c${SEPARATORS.LS}d${SEPARATORS.NEL}e`;
  const line = agentEndLine(text);
  const bytes = Buffer.from(`${line}\n`, "utf8");
  const byteAt = (needle: string): number => {
    const at = bytes.indexOf(Buffer.from(needle, "utf8"));
    if (at < 0) throw new Error(`fixture line does not contain ${JSON.stringify(needle)}`);
    return at;
  };
  const cuts = [
    byteAt("\u{1F600}") + 1, // inside the 4-byte emoji
    byteAt("\u4F60") + 2, // inside the 3-byte CJK char
    byteAt(SEPARATORS.LS) + 1, // inside U+2028 (e2 80 a8)
    byteAt(SEPARATORS.NEL) + 1, // inside U+0085 (c2 85)
  ].sort((a, b) => a - b);

  let drive = driveRealChildPump([line], { pieces: [cuts] });
  let exited = await waitForChildExit(drive, CHILD_EXIT_MS);
  // On a busy machine one read can collect every write; that drive tested nothing, so take another.
  for (let more = 9; more > 0 && exited && drive.lineByteLengths().length === 1; more--) {
    drive.stop();
    drive = driveRealChildPump([line], { pieces: [cuts] });
    exited = await waitForChildExit(drive, CHILD_EXIT_MS);
  }

  assert(
    drive.spawnError() === undefined,
    `(6) the chunked child started (${String(drive.spawnError())}; child stderr ${JSON.stringify(drive.childStderr().slice(0, 80))})`,
  );
  // The subject must have actually happened on the pipe: the reader was handed the line in pieces,
  // and at least one of those pieces ENDED inside a multi-byte character — the shape a per-chunk
  // `toString("utf8")` turns into U+FFFD. A stream that coalesced the child's writes into one read
  // would leave this row green with the decoder deleted, so it says what it required.
  assert(
    drive.lineByteLengths().length > 1,
    `(6) and the stream really did tear the line across reads — the reader was handed ${String(drive.lineByteLengths().length)} pieces (${String(drive.lineByteLengths().join("+"))} bytes), not one chunk`,
  );
  assert(
    exited === true && drive.agentEnds.length === 1,
    `(6) a line torn across ${String(cuts.length + 1)} writes still completes the dispatch (exited=${String(exited)}, agentEnds=${String(drive.agentEnds.length)})`,
  );
  assert(
    drive.lines.length === 1 &&
      drive.lines[0] === line &&
      textOf(drive.agentEnds[0]) === text &&
      !drive.lines.join("").includes("\uFFFD"),
    `(6) and the line the handler was handed is BYTE-IDENTICAL to what the child wrote, with no U+FFFD anywhere — the halves of a character split across two reads are carried, not replaced (${JSON.stringify(String(drive.lines[0] ?? "").slice(0, 40))})`,
  );
  drive.stop();
}

// ── (6b) A LONG SESSION'S FINAL EVENT, SEVERAL MEGABYTES OVER A REAL PIPE ───
{
  // The final `agent_end` carries every message of its segment. A real pipe delivers it in blocks, so
  // all of it is "unterminated" until its last read: a bound below its size cuts its start off, and
  // the finished child is never told to exit.
  const text = "x".repeat(6 * 1024 * 1024);
  const drive = driveRealChildPump([agentEndLine(text)]);
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS * 5);
  assert(
    exited === true && drive.agentEnds.length === 1 && textOf(drive.agentEnds[0]) === text,
    `(6b) a 6 MB final event ends the dispatch with its text whole (exited=${String(exited)}, agentEnds=${String(drive.agentEnds.length)})`,
  );
  drive.stop();
}

// ── (7) A FINAL LINE WITH NO NEWLINE STILL REACHES THE HANDLER ─────────────
{
  // An unbuffered child can write its last event and exit in one flush, leaving no `\n` behind it.
  // That line is still a line the child wrote, and here it is the `agent_end`: a reader that waits
  // for a terminator that will never arrive leaves the dispatch un-ended with the answer already in
  // the buffer.
  const text = `last${SEPARATORS.LS}unterminated`;
  const drive = driveRealChildPump([agentEndLine(text)], { unterminated: true });
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS);

  assert(
    drive.spawnError() === undefined,
    `(7) the unterminated child started (${String(drive.spawnError())})`,
  );
  assert(
    exited === true && drive.seenAgentEnd() === true && drive.stdinEnded() === true,
    `(7) a final line with no trailing newline is FLUSHED at end-of-stream, so it ends the dispatch and the child exits on its own (exited=${String(exited)}, seen=${String(drive.seenAgentEnd())}, stdinEnded=${String(drive.stdinEnded())})`,
  );
  assert(
    drive.lines.length === 1 && textOf(drive.agentEnds[0]) === text,
    `(7) and the flushed line is the whole line, separator intact (${JSON.stringify(String(textOf(drive.agentEnds[0]))).slice(0, 40)})`,
  );
  drive.stop();
}

// ── (8) THE HANDLER GETS THE CRLF LINE WITHOUT ITS `\r` ────────────────────
{
  // Row (3) proves a CRLF `agent_end` parses, which a `\r` left at the end of the line would also
  // have allowed: `JSON.parse` tolerates trailing whitespace. What the contract says is that the
  // byte immediately before the terminator is part of the terminator, so the handler must be handed
  // a line that ENDS at the closing brace. Asserted on the raw line, before any parser softened it.
  const drive = driveRealChildPump([agentEndLine(`crlf${SEPARATORS.NEL}value`) + "\r"]);
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS);

  assert(
    exited === true && drive.lines.length === 1,
    `(8) the CRLF row produced exactly one line (exited=${String(exited)}, lines=${String(drive.lines.length)})`,
  );
  assert(
    drive.lines[0]?.endsWith("}") === true && !drive.lines[0]?.endsWith("\r"),
    `(8) the line ENDS with the JSON's closing brace and carries no trailing \\r — the byte before \\n is the terminator, not data (${JSON.stringify(String(drive.lines[0] ?? "").slice(-4))})`,
  );
  drive.stop();
}

// ── (9) THE BOUND NEVER CLIPS A LINE THE CHILD TERMINATED ─────────────────
{
  // The contract's exact words: completed lines always reach the handler, and only the
  // un-terminated remainder is clipped. So a line the child FINISHED that is bigger than the bound
  // must arrive whole — both when it lands in one read and when it arrives across reads, which is
  // why the clip sits after the scan rather than before it. A clip applied before the scan hands
  // over the newest bound-worth of a line the child completed: unparseable, and the dispatch sits to
  // its bound with the answer in the buffer.
  //
  // Driven over a stream this process owns rather than a child, and that is the honest shape for
  // THIS row: the question is where in `handleData` the clip falls, and the only input that asks it
  // is a chunk that already contains the whole terminated line. A real pipe will not supply one — a
  // megabyte write reaches the parent in blocks, so the line's `\n` is always still to come when the
  // bound has already been passed, and the bound's own rule is what clips it there. Row (4) and row
  // (6) are the rows that speak to a real pipe; this one speaks to the module.
  const text = `big${SEPARATORS.LS}answer`;
  const answer = agentEndLine(text);
  const over = Math.floor(MAX_UNTERMINATED_LINE_CHARS * 1.5);
  const fatLine = `${answer.slice(0, answer.length - 1)}${"e".repeat(over)}}`;

  const oneShot = driveReaderOverPassThrough({ highWaterMark: 8 * 1024 * 1024 });
  oneShot.stream.write(Buffer.from(`${fatLine}\n`, "utf8"));
  await tick();
  assert(
    oneShot.lines.length === 1 && oneShot.lines[0] === fatLine,
    `(9) a TERMINATED line of ${String(fatLine.length)} chars — above the ${String(MAX_UNTERMINATED_LINE_CHARS)}-char bound — reaches the handler INTACT when it arrives in one read: the bound clips the un-terminated remainder and is never a line-length limit (lines=${String(oneShot.lines.length)}, kept=${String((oneShot.lines[0] ?? "").length)})`,
  );
  oneShot.close();

  // The same line across reads: bytes the scan has not reached yet are still part of a line the
  // child terminated, so the clip must not have taken any of them either.
  const mid = Math.floor(fatLine.length / 2);
  const across = driveReaderOverPassThrough({ highWaterMark: 8 * 1024 * 1024 });
  across.stream.write(Buffer.from(fatLine.slice(0, mid), "utf8"));
  across.stream.write(Buffer.from(`${fatLine.slice(mid)}\n`, "utf8"));
  await tick();
  assert(
    across.lines.length === 1 && across.lines[0] === fatLine,
    `(9) and the same terminated line arrives INTACT when it is torn across two reads — the clip waits for the scan, so half-received bytes are never clipped away (lines=${String(across.lines.length)}, kept=${String((across.lines[0] ?? "").length)})`,
  );
  across.close();

  // The clause that keeps this a bound: the same fat line with NO terminator anywhere is clipped to
  // the newest bound-worth, so a child that streams without ever writing a newline cannot grow the
  // parent. Row (9) spares a terminated line; this is the half it costs nothing to spare.
  const unbounded = driveReaderOverPassThrough({ highWaterMark: 8 * 1024 * 1024 });
  unbounded.stream.write(Buffer.from("p".repeat(over), "utf8"));
  unbounded.stream.end();
  await tick();
  assert(
    unbounded.lines.length === 1 &&
      unbounded.lines[0]?.length === MAX_UNTERMINATED_LINE_CHARS,
    `(9) and the UNTERMINATED run the bound exists for is still clipped to exactly the bound — the newest ${String(MAX_UNTERMINATED_LINE_CHARS)} chars of what the child wrote, no more (kept=${String((unbounded.lines[0] ?? "").length)})`,
  );
  unbounded.close();
}


console.log(
  `\nspawn inflight line boundaries #2783 ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());

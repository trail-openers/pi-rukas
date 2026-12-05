#!/usr/bin/env bun
/**
 * #2783 — a dispatch's stdout is split on `\n` and on nothing else.
 *
 * `attachStdoutLinePump` (`spawn-inflight.ts`) read the child's stdout through node's
 * `readline`. On node that splits a line on `\n` and `\r\n`; under bun — which is what runs
 * `bin/pi-rukas-headless`, so every headless cycle — it ALSO splits on U+2028 LINE SEPARATOR,
 * U+2029 PARAGRAPH SEPARATOR and U+0085 NEXT LINE. JSON leaves all three raw inside a string
 * value, and a child prints the file contents it read, so a line carrying one is torn in two:
 * neither half parses, so the `agent_end` never arrives, stdin is never closed, and the spawn
 * sits until its bound kills a child that had already answered.
 *
 * The pump's contract is therefore the one-shot rpc pump's (`rpc-oneshot-child.ts`, #2776): split
 * on `\n`, nothing else, and keep the un-terminated remainder inside a bound so a stream that
 * never emits a newline cannot grow the parent.
 *
 * Rows, all through the REAL pump over a REAL child process (`lib/stdout-line-pump-2783.ts`) — a
 * re-implemented splitter would prove the splitter and not the pump:
 *   (1) a separator inside a string value survives whole: one line, the parsed `agent_end`'s text
 *       equals the separators verbatim, the completion fires, and the CHILD exits on its own
 *       (which needs the close, so a bound-killed child can never satisfy the row)
 *   (2) all three separators together, and one of each, as the single row's shape
 *   (3) a `\r` before the `\n` behaves as it did with `readline`, which trimmed the trailing `\r`:
 *       the CRLF event parses and the lone-`\r` noise line is the only thing that reaches the
 *       stderr sink
 *   (4) a line past the pump's bound is CLIPPED, and clipping is not dropping: the bounded stream
 *       still delivers its `agent_end` while the unbounded one does not
 *   (5) the pump's own bookkeeping survives the change: line count, the raw-event stream, the
 *       assistant-`message_end` observer, and a non-JSON line counted as life rather than parsed
 *   (6) a chunk boundary INSIDE a multi-byte character is not a fault: the child writes a line in
 *       pieces that cut inside a 4-byte emoji, a 3-byte CJK char and each of U+2028/U+0085, and the
 *       text the handler parsed is byte-identical with no U+FFFD anywhere. This is what a per-chunk
 *       `chunk.toString("utf8")` costs: each half of a torn character becomes the replacement
 *       character, and a decoder that carries a partial sequence across reads is the only reader
 *       that can hand the line over whole.
 *   (7) a final line with NO trailing newline still reaches the handler, because end-of-stream is
 *       where an unbuffered child's last event lives
 *   (8) the handler receives a CRLF line WITHOUT its `\r` — the parse above only proves the JSON
 *       still parsed, which a `\r` that survived into the line would also have allowed
 *   (9) a TERMINATED line longer than the bound reaches the handler INTACT: the bound is a memory
 *       rule on the un-terminated remainder, so it is never a line-length limit for a line the
 *       child finished. A clip applied before the scan fails this row, because the newest bound-worth
 *       of the line is what gets handed over.
 *
 * The child is the stub in `fixtures/line-separator-child-2783.ts`: it prints its lines and keeps
 * stdin open until the parent closes it, so "no hang" is the child's own exit rather than the
 * absence of a timeout. Row (6) asks it to write each line in pieces that cut inside a multi-byte
 * sequence, and row (7) to leave its last line unterminated. No `pi` binary, no model, no network,
 * no forge.
 */

import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { MAX_UNTERMINATED_LINE_CHARS } from "../src/stdout-line-split.ts";
import {
  SEPARATORS,
  driveReaderOverPassThrough,
  driveRealChildPump,
  separatorText,
  waitForChildExit,
} from "./lib/stdout-line-pump-2783.ts";

const { assert, failures } = makeAssert();

/** How long a healthy row lets its child take to exit. A correct pump closes stdin the instant
 *  the `agent_end` line lands, so a real child is gone in the spawn-to-exit window (~0.1 s here);
 *  a row that needs the whole window is the hang, and the row says so rather than blocking. */
const CHILD_EXIT_MS = 2000;

/** One `agent_end` whose text carries `text`, in the shape Pi stamps it. */
function agentEndLine(text: string): string {
  return JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", stopReason: "endTurn", content: [{ type: "text", text }] }],
  });
}

/** The text the pump's handler read back out of a parsed `agent_end`, through the project's own
 *  event shape rather than a hand-made one — if `PiJsonEvent` moved, this row moves with it. */
function textOf(event: PiJsonEvent | undefined): unknown {
  return event?.messages?.[0]?.content?.[0]?.text;
}

// ── (1) + (2) THE SEPARATORS SURVIVE, THE CHILD EXITS ─────────────────────
for (const [label, text] of [
  ["all three separators", separatorText()],
  ["LS alone", `x${SEPARATORS.LS}y`],
  ["PS alone", `x${SEPARATORS.PS}y`],
  ["NEL alone", `x${SEPARATORS.NEL}y`],
] as const) {
  const drive = driveRealChildPump([
    JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "endTurn",
        content: [{ type: "text", text: `turn ${label}` }],
      },
    }),
    agentEndLine(text),
  ]);
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS);

  assert(
    drive.spawnError() === undefined,
    `(0) ${label}: the stub child started — every row below is about the pump, not a child that never ran (${String(drive.spawnError())})`,
  );
  assert(
    exited === true && drive.seenAgentEnd() === true && drive.stdinEnded() === true,
    `(1) ${label}: the child's final agent_end is SEEN, closes stdin, and the child exits on its own rather than sitting to its bound (exited=${String(exited)}, seen=${String(drive.seenAgentEnd())}, stdinEnded=${String(drive.stdinEnded())})`,
  );
  assert(
    drive.agentEnds.length === 1 && textOf(drive.agentEnds[0]) === text,
    `(2) ${label}: the value arrives INTACT — the separators inside the JSON string are the same characters the child wrote (${JSON.stringify(String(textOf(drive.agentEnds[0])))})`,
  );
  assert(
    drive.lines.length === 2 && drive.stderr() === "",
    `(2) ${label}: nothing was torn — two lines in, zero unparsed lines to the stderr sink (${String(drive.lines.length)} lines, stderr ${JSON.stringify(drive.stderr().slice(0, 40))})`,
  );
  assert(
    drive.lines.some(
      (l) => l.includes(SEPARATORS.LS) || l.includes(SEPARATORS.PS) || l.includes(SEPARATORS.NEL),
    ) ===
      (text.includes(SEPARATORS.LS) ||
        text.includes(SEPARATORS.PS) ||
        text.includes(SEPARATORS.NEL)),
    `(2) ${label}: the separator is still IN the line the handler was handed, not silently removed by the splitter`,
  );
  drive.stop();
}

// ── (3) A TRAILING `\r` STILL TRIMS, AS READLINE TRIMMED IT ────────────────
{
  // A child on a Windows-ish pipeline writes CRLF. `readline`'s default removed the trailing
  // `\r` before handing the line over, so `JSON.parse` saw a clean line; the pump must not turn
  // that into "every CRLF line is unparsed noise", which is what a naive `split("\n")` would do.
  const text = `crlf${SEPARATORS.LS}turn`;
  const drive = driveRealChildPump([`${agentEndLine(text)}\r`]);
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS);

  assert(
    exited === true && drive.agentEnds.length === 1,
    `(3) a CRLF agent_end still completes the dispatch — the trailing \\r is trimmed, not parsed as part of the JSON (exited=${String(exited)}, agentEnds=${String(drive.agentEnds.length)})`,
  );
  assert(
    textOf(drive.agentEnds[0]) === text,
    "(3) and its text kept the \\r-free value with the separator intact",
  );

  // The other arm: a bare `\r` line is not JSON either way, so it is counted as life and dropped
  // to the stderr sink — the same reading readline gave, where the empty-after-trim line reached
  // the handler and the handler's parse failure routed it to stderr.
  const noise = driveRealChildPump(["\r", agentEndLine("after the crlf noise")]);
  const noiseExited = await waitForChildExit(noise, CHILD_EXIT_MS);
  // What `readline`'s default `input` transform did with a line that is nothing but `\r`: it
  // trimmed it to the empty string, and the pump's handler returns early on an empty line, so the
  // line was counted and NOTHING reached the stderr sink. The pump must keep that reading — a `\r`
  // is a separator's twin and a child that emits one is not reporting a parse failure.
  assert(
    noiseExited === true &&
      noise.linesSeen() === 2 &&
      noise.agentEnds.length === 1 &&
      noise.stderr() === "",
    `(3) a lone \\r line is counted as a line and trimmed to nothing rather than reported as unparsed output (${String(noise.linesSeen())} lines, stderr ${JSON.stringify(noise.stderr().slice(0, 12))})`,
  );
  // And the reading neither splitter may give: a `\r` that is not the byte before a `\n` is data,
  // not a line terminator. `readline`'s default removed `\r` from before every `\n` and from the
  // end of a stream; a mid-line `\r` is left alone, and the line then reaches the parser, whose
  // failure the handler routes to the stderr sink. A splitter that stripped every `\r` would make
  // this line parse — a silent difference between the two splitters, caught here.
  const midCarriage = driveRealChildPump(['{"type":"agent_end"\r"x"}']);
  const midCarriageExited = await waitForChildExit(midCarriage, CHILD_EXIT_MS);
  assert(
    midCarriageExited === false &&
      midCarriage.agentEnds.length === 0 &&
      midCarriage.lines.join("|") === '{"type":"agent_end"\r"x"}' &&
      midCarriage.stderr().includes('\r"x"}'),
    `(3) a \\r mid-line is data rather than a terminator — the line reaches the parser with its \\r inside and its parse failure is kept on the stderr sink (exited=${String(midCarriageExited)}, line ${JSON.stringify(midCarriage.lines.join("|"))})`,
  );
  midCarriage.stop();
  noise.stop();
}

// ── (4) THE BOUND CLIPS THE UNTERMINATED REMAINDER; IT DOES NOT DROP LINES ─
{
  // The pump keeps only the bytes after the last `\n` it has read, and that buffer is bounded.
  // Clipping is a MEMORY rule: a stream that never emits a newline would otherwise grow the
  // parent for as long as the child lived. What must NOT happen is a clip that loses lines the
  // child already terminated — so the same event is driven at two sizes and the bounded one is
  // the control: if clipping dropped completed lines, BOTH rows would fail.
  const text = `padded${SEPARATORS.LS}answer`;
  const answer = agentEndLine(text);
  // The padding is a terminated JSON line of its own, not a byte blob: a run of `p` would be
  // unparsed output and would land on the stderr sink for reasons that have nothing to do with the
  // bound. As lines, the two rows differ only in SIZE, which is what makes the bounded one the
  // control for the unbounded one below.
  const padTo = (bytes: number): string => {
    const overhead = 1 + answer.length + 1;
    const pad = "p".repeat(Math.max(0, bytes - overhead - 12));
    return JSON.stringify({ type: "message_update", pad });
  };

  const bounded = driveRealChildPump([padTo(300 * 1024), answer]);
  const boundedExited = await waitForChildExit(bounded, CHILD_EXIT_MS);
  assert(
    boundedExited === true &&
      bounded.agentEnds.length === 1 &&
      textOf(bounded.agentEnds[0]) === text,
    `(4) a stream whose unterminated run passes the pump's bound still delivers its agent_end intact — the bound clips the unflushed remainder, not the child's completed lines (exited=${String(boundedExited)}, agentEnds=${String(bounded.agentEnds.length)})`,
  );
  assert(
    bounded.stderr() === "",
    "(4) and the padding line is counted, not routed to the stderr sink as unparsed noise",
  );

  // The arm that states what the bound costs, exactly as the one-shot pump states it: an
  // `agent_end` GLUED behind a longer-than-bound run of newline-free bytes never becomes a line,
  // because the start of its line is what the newest-bytes window gave up. It is pinned rather
  // than wished away — a "fix" that claimed to bound the buffer and lose nothing would be a buffer
  // that is not bounded. The run is a genuine newline-free stream, not a concatenation of JSON
  // lines: the child writes a byte run with no terminator in it, which is the shape the bound
  // exists for. `\r` is deliberately absent, because the pump's `\r` rule is row (3)'s subject and
  // a `\r` here would make the row's cause ambiguous.
  //
  // The assertion is about the CLIPPED BYTES, not only the outcome: an unbounded buffer would also
  // leave this child un-exited (its line is over a megabyte and reaches `JSON.parse` unparseable
  // either way), so `exited === false` alone would stay green with the bound deleted. What only the
  // clip produces is a remainder that starts in the MIDDLE of the run — the start of its own line
  // given up — while its tail still carries the `agent_end`.
  const gluedRun = "p".repeat(MAX_UNTERMINATED_LINE_CHARS + 64 * 1024);
  const glued = driveRealChildPump([gluedRun + answer]);
  const gluedExited = await waitForChildExit(glued, CHILD_EXIT_MS);
  const gluedTail = glued.lines.at(-1) ?? "";
  assert(
    gluedExited === false && glued.agentEnds.length === 0,
    `(4) the agent_end GLUED behind a longer-than-bound newline-free run never becomes a line, so nothing closes stdin and the backstop ends the child (exited=${String(gluedExited)}, agentEnds=${String(glued.agentEnds.length)})`,
  );
  // The three clauses each rule out a different way this row could pass without a bound: a reader
  // that kept everything (`length`), one that dropped the tail instead of the head
  // (`endsWith(answer)`), and one that dropped the whole line rather than clipping its head
  // (`startsWith` of the run, and no newline in what it kept).
  assert(
    gluedTail.length <= MAX_UNTERMINATED_LINE_CHARS &&
      gluedTail.length < (gluedRun + answer).length &&
      gluedTail.endsWith(answer) &&
      !gluedTail.includes("\n") &&
      gluedRun.startsWith(gluedTail.slice(0, 32)),
    `(4) and the reason is the CLIP, not the length: the reader holds strictly less than the child wrote and at most the bound of bytes, its tail still carries the agent_end, and what it kept starts mid-run — the start of its own line is what the window gave up (kept ${String(gluedTail.length)} of ${String((gluedRun + answer).length)} bytes)`,
  );
  glued.stop();
  bounded.stop();
}

// ── (5) THE PUMP'S OWN BOOKKEEPING SURVIVES THE SPLITTER ───────────────────
{
  const text = `deck${SEPARATORS.NEL}stream`;
  const drive = driveRealChildPump([
    JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "tc-1", name: "bash", arguments: { command: "echo" } }],
      },
    }),
    "not json at all",
    agentEndLine(text),
  ]);
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS);

  assert(
    drive.linesSeen() === 3,
    `(5) the pump counts every line the child wrote, separators included (${String(drive.linesSeen())} counted of 3 written)`,
  );
  assert(
    drive.rawEvents.length === 2 &&
      drive.assistantMessageEnds.length === 1 &&
      drive.assistantMessageEnds[0]?.message?.content?.[0]?.type === "toolCall",
    `(5) the deck's raw-event stream and the reviewer bounds' assistant message_end still see the tool call (${String(drive.rawEvents.length)} parsed, ${String(drive.assistantMessageEnds.length)} assistant)`,
  );
  assert(
    drive.stderr().includes("not json at all"),
    "(5) and the non-JSON line reaches the stderr sink, which is what makes it count as life rather than vanish",
  );
  assert(
    exited === true && drive.seenAgentEnd() === true && drive.stdinEnded() === true,
    "(5) the whole three-line stream still ends the dispatch",
  );
  drive.stop();
}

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

  const drive = driveRealChildPump([line], { pieces: [cuts] });
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS);

  assert(
    drive.spawnError() === undefined,
    `(6) the chunked child started (${String(drive.spawnError())}; child stderr ${JSON.stringify(drive.childStderr().slice(0, 80))})`,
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
  const text = `big${SEPARATORS.LS}answer`;
  const answer = agentEndLine(text);
  const over = Math.floor(MAX_UNTERMINATED_LINE_CHARS * 1.5);
  const fatLine = `${answer.slice(0, answer.length - 1)}${"e".repeat(over)}}`;

  const oneShot = driveRealChildPump([fatLine]);
  const oneShotExited = await waitForChildExit(oneShot, CHILD_EXIT_MS);
  assert(
    oneShotExited === true &&
      oneShot.lines.length === 1 &&
      oneShot.lines[0] === fatLine &&
      textOf(oneShot.agentEnds[0]) === text,
    `(9) a TERMINATED line of ${String(fatLine.length)} chars — above the ${String(MAX_UNTERMINATED_LINE_CHARS)}-char bound — reaches the handler INTACT in one read: the bound clips the un-terminated remainder and is never a line-length limit (exited=${String(oneShotExited)}, lines=${String(oneShot.lines.length)}, kept=${String((oneShot.lines[0] ?? "").length)})`,
  );
  oneShot.stop();

  // The same line across reads: bytes the scan has not reached yet are still the child's completed
  // line, so the clip must not have taken any of them either.
  const mid = Math.floor(fatLine.length / 2);
  const across = driveRealChildPump([fatLine], { pieces: [[mid]] });
  const acrossExited = await waitForChildExit(across, CHILD_EXIT_MS);
  assert(
    acrossExited === true &&
      across.lines.length === 1 &&
      across.lines[0] === fatLine &&
      textOf(across.agentEnds[0]) === text,
    `(9) and the same terminated line arrives INTACT when it is torn across two reads — the clip waits for the scan, so half-received bytes are never clipped away (exited=${String(acrossExited)}, kept=${String((across.lines[0] ?? "").length)})`,
  );
  across.stop();
}

// ── (10) `close()` DETACHES AND SILENCES ────────────────────────────────
{
  // The spawn's `finally` calls `close` so a child that lingers after `exit` — a grandchild holding
  // the pipe — cannot keep the reader and its callback alive past the spawn that made them. Two
  // halves, both observable on a stream this process owns: after `close` the reader is deaf, and it
  // has left no listeners behind on the stream.
  const drive = driveReaderOverPassThrough();
  const first = JSON.stringify({ type: "message_end", message: { role: "assistant" } });
  drive.stream.write(`${first}\n`);
  const before = drive.listeners();
  assert(
    drive.lines.length === 1 &&
      drive.lines[0] === first &&
      before.data === 1 &&
      before.end === 1,
    `(10) before close the reader is attached and hears its line (lines=${String(drive.lines.length)}, listeners data=${String(before.data)} end=${String(before.end)})`,
  );

  drive.close();
  drive.stream.write(`${JSON.stringify({ type: "message_end", message: { role: "assistant" } })}\n`);
  const after = drive.listeners();
  assert(
    drive.lines.length === 1,
    `(10) after close the reader is DEAF — a line written on the same stream reaches nobody (lines=${String(drive.lines.length)})`,
  );
  assert(
    after.data === 0 && after.end === 0,
    `(10) and it left no listeners behind on the stream (data=${String(after.data)}, end=${String(after.end)})`,
  );
}

// ── (11) A HELD `\r` AT THE CLIP IS STILL A `\r`, NOT A TERMINATOR ─────────
{
  // The clip runs after the scan, on bytes whose terminator has not arrived. The one `\r` the clip
  // can strand at the head of the window is one the scan will meet again as an ordinary byte, so the
  // rule has to survive the clip: only the byte immediately before a `\n` is the terminator. A
  // "simplification" that trimmed a `\r` wherever the clip cut would eat a byte of the child's data
  // and, worse, decide a terminator before the stream had written one.
  const run = `${"p".repeat(MAX_UNTERMINATED_LINE_CHARS)}\r\n`;
  const answer = agentEndLine(`after${SEPARATORS.PS}clip`);
  // The final byte of the run's terminator is written on its own, so the `\r` is the newest byte of
  // an over-bound window when the clip next runs.
  const drive = driveRealChildPump([run, answer], { pieces: [[run.length - 1]] });
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS);

  assert(
    drive.spawnError() === undefined,
    `(11) the clipped child started (${String(drive.spawnError())})`,
  );
  assert(
    exited === true && drive.agentEnds.length === 1,
    `(11) an agent_end that follows a longer-than-bound run whose terminator arrived in a separate flush still completes the dispatch (exited=${String(exited)}, agentEnds=${String(drive.agentEnds.length)})`,
  );
  const first = drive.lines[0] ?? "";
  assert(
    first.length <= MAX_UNTERMINATED_LINE_CHARS &&
      first.startsWith("p") &&
      !first.endsWith("\r"),
    `(11) and the clipped line keeps every byte the child wrote except the terminator — what the clip left at the head of the window is data, and only the byte before \\n was a terminator (kept=${String(first.length)}, endsWithCR=${String(first.endsWith("\r"))})`,
  );
  drive.stop();
}

console.log(
  `\nspawn inflight line separators #2783 ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());

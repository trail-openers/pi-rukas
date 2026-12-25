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
 *   (6)-(9) the reader's OWN boundaries — a chunk boundary inside a multi-byte character, a final
 *       line with no newline, the CRLF trim, and a terminated line past the bound — live in
 *       `test-spawn-inflight-line-boundaries-2783.ts`, which shares this file's lib and `assert`. The
 *       split is along the two questions the one fault raises: what ENDS a line (rows 1-5, 10-11
 *       here) versus what the bytes ARRIVE in and what the bound may CUT (there).
 *
 * The child is the stub in `fixtures/line-separator-child-2783.ts`: it prints its lines and keeps
 * stdin open until the parent closes it, so "no hang" is the child's own exit rather than the
 * absence of a timeout. No `pi` binary, no model, no network, no forge.
 */

import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { MAX_UNTERMINATED_LINE_CHARS } from "../src/stdout-line-split.ts";
import {
  SEPARATORS,
  agentEndLine,
  driveReaderOverPassThrough,
  driveRealChildPump,
  separatorText,
  textOf,
  waitForChildExit,
  waitForFlushedLine,
} from "./lib/stdout-line-pump-2783.ts";

const { assert, failures } = makeAssert();

/** How long a healthy row lets its child take to exit. A correct pump closes stdin the instant
 *  the `agent_end` line lands, so a real child is gone in the spawn-to-exit window (~0.1 s here);
 *  a row that needs the whole window is the hang, and the row says so rather than blocking. */
const CHILD_EXIT_MS = 2000;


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
  // The run is a genuine newline-free stream, not a concatenation of JSON lines, and it carries the
  // case's separator on purpose: the bound counts UTF-16 units while the child writes UTF-8 bytes, so
  // a run of pure ASCII would leave the row's two currencies identical and its numbers a coincidence.
  // With one U+2028 in the window, the bytes the reader gave up are two fewer than the units, which is
  // what makes `kept` below sit where the clip put it rather than at a round bound.
  const gluedRun = `${"p".repeat(MAX_UNTERMINATED_LINE_CHARS + 64 * 1024)}${SEPARATORS.LS}`;
  const glued = driveRealChildPump([gluedRun + answer], { unterminated: true });
  const gluedExited = await waitForChildExit(glued, CHILD_EXIT_MS);
  // The flushed remainder, not whatever `pending` held when the bound expired. The child writes this
  // line WITHOUT its newline (that is the shape the bound exists for), so the reader only hands the
  // window over on the stream's `end` — which follows the child's death, itself seconds after the wait
  // below gives up. Sampling `lines` at the moment of the assertion would have the row describe a
  // mid-stream snapshot of a buffer still being clipped, and report that snapshot's numbers.
  const gluedTail = (await waitForFlushedLine(glued, CHILD_EXIT_MS * 10)) ?? "";
  assert(
    glued.agentEnds.length === 0,
    `(4) the agent_end GLUED behind a longer-than-bound newline-free run never becomes a line while it is being streamed, so the dispatch never completes and only the backstop ends the child (agentEnds=${String(glued.agentEnds.length)})`,
  );
  // The three clauses each rule out a different way this row could pass without a bound: a reader
  // that kept everything (`length`), one that dropped the tail instead of the head
  // (`endsWith(answer)`), and one that dropped the whole line rather than clipping its head
  // (`startsWith` of the run, and no newline in what it kept).
  // The reader holds strictly less than the child wrote (`<`), never more than the bound, and its
  // tail still ends with the `agent_end` — so the window gave up the START of the run, which is the
  // clip's signature and not a property of the stream's length. Compared in BYTES on both sides, the
  // currency the clip counts reads in: the run contains the separator, whose three UTF-8 bytes are
  // one unit of the bound's currency, and mixing the two made this row report the reader holding one
  // byte MORE than the child wrote.
  assert(
    // The bound counts UTF-16 code units and the child wrote UTF-8 bytes, so the window's size is
    // `<=` the bound rather than equal to it: the separator inside the `agent_end` costs two bytes
    // more than it costs units, and the bytes the run gave up are measured in the same currency.
    gluedTail.length <= MAX_UNTERMINATED_LINE_CHARS &&
      gluedTail.length < Buffer.byteLength(gluedRun + answer, "utf8") &&
      gluedTail.endsWith(answer) &&
      !gluedTail.includes("\n") &&
      gluedRun.startsWith(gluedTail.slice(0, 32)),
    `(4) and the reason is the CLIP, not the length: the reader holds strictly less than the child wrote and at most the bound of bytes, its tail still carries the agent_end, and what it kept starts mid-run — the start of its own line is what the window gave up (kept ${String(gluedTail.length)} chars of ${String(Buffer.byteLength(gluedRun + answer, "utf8"))} bytes)`,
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
  // A whole bound of bytes goes through the pipe first, which takes seconds and is no hang.
  const exited = await waitForChildExit(drive, CHILD_EXIT_MS * 10);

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

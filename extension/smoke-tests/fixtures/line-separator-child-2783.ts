#!/usr/bin/env bun
/**
 * The stub child behind `test-spawn-inflight-line-separators-2783.ts` (#2783).
 *
 * It is NOT a `pi` and is never given a prompt: the thing under test is what reads THIS child's
 * stdout, so all this process has to do is print JSONL event lines of its own choosing and then
 * stay alive until the pump's owner closes stdin — the same shape Pi's rpc mode gives the parent
 * (keep the read end open, shut down on its end). No model, no network, no forge.
 *
 * Its one job is to put the separators on the pipe RAW. `JSON.stringify` leaves U+2028, U+2029 and
 * U+0085 unescaped inside a string value, so the bytes below are exactly the bytes a `pi` child
 * writes when a file it read contained them — which is the case bun's `readline` splits in two. The
 * lines arrive as the JSON array in `argv[1]` (a file, not an argument, so a padding row can hand
 * over a megabyte without `E2BIG`), and the fixture writes them with an explicit `\n` of its own so
 * what the pump reads is this process's own stdout and nothing else.
 *
 * `argv[2..]` optionally selects the two shapes a single `write` cannot produce:
 *   - `pieces=<cuts>` — `cuts` is a JSON array, one entry per line, each entry a list of BYTE
 *     offsets at which that line's buffer is torn across separate writes with an await between
 *     them. The await is what makes the pump see them as separate `data` events rather than one
 *     coalesced pipe read; the offsets are chosen by the row to fall INSIDE a multi-byte sequence,
 *     which is how a reader that decodes each chunk on its own turns a character into U+FFFD.
 *   - `unterminated` — the final line is written with no `\n`, and the child then ends its OWN
 *     stdout: that is what a last write flushed by an exiting child looks like from the parent's
 *     side, and it is the only way the reader's `end` path ever runs. A child that wrote its last
 *     line and then blocked on stdin would hold the write end open forever, and the row about a
 *     line no `\n` terminated would be waiting for a terminator its child deliberately omitted.
 *     The stdin wait is attached but NOT started: under bun a stdin `resume()` taken up before that
 *     queued `end` reaches the pipe suppresses the `end` outright, and the parent waits for a
 *     flush its child already performed. The read end is armed the moment `close` says it is drained.
 */

import { readFileSync } from "node:fs";

const payloadFile = process.argv[2];
if (!payloadFile) {
  process.stderr.write("line-separator-child: no payload file on argv\n");
  process.exit(2);
}

let lines: string[];
try {
  lines = JSON.parse(readFileSync(payloadFile, "utf8")) as string[];
} catch {
  process.stderr.write("line-separator-child: payload file is not a JSON array\n");
  process.exit(2);
}

/** The mode knobs: `pieces=[[1,2],[]]` and/or `unterminated`, each optional and in any order. */
const opts = process.argv.slice(3);
const unterminated = opts.includes("unterminated");
const piecesArg = opts.find((o) => o.startsWith("pieces="));
let cuts: number[][] = [];
if (piecesArg) {
  try {
    cuts = JSON.parse(piecesArg.slice("pieces=".length)) as number[][];
  } catch {
    process.stderr.write("line-separator-child: pieces is not a JSON array of arrays\n");
    process.exit(2);
  }
}

// How the bytes reach the pipe. A single `write` of a megabyte is handed to the kernel in blocks,
// and the parent's reads then cut that stream wherever a block ended — which can be in the middle of
// a character, but is never a boundary the row chose. A row whose subject is a boundary it named has
// to be given one the stream cannot move: this writes in pieces below the pipe's own coalescing
// threshold and lets the loop turn between them, and every row pays the same way so the shapes stay
// comparable.
const WRITE_CHUNK_BYTES = 16 * 1024;

for (const [i, line] of lines.entries()) {
  const term = i === lines.length - 1 && unterminated ? "" : "\n";
  const buf = Buffer.from(`${line}${term}`, "utf8");
  // Where the row asked to tear the line, plus the ends of the ordinary blocks we write in.
  const boundaries = [...(cuts[i] ?? [])];
  for (let at = WRITE_CHUNK_BYTES; at < buf.length; at += WRITE_CHUNK_BYTES) boundaries.push(at);
  boundaries.push(buf.length);
  boundaries.sort((a, b) => a - b);
  let from = 0;
  for (const to of boundaries) {
    if (to <= from) continue;
    process.stdout.write(buf.subarray(from, to));
    from = to;
    // Between writes only, so a row that writes one small line pays no timer. The delay is what
    // keeps the pieces from coalescing into one read on the parent's side.
    if (from < buf.length) await new Promise((r) => setTimeout(r, 0));
  }
}

// A `pi` in rpc mode waits for the next command on stdin and shuts down when that read end closes.
// The stub does the same, so the pump's close is what ends this child rather than the case's
// wall-clock bound — a spawn that "succeeded" because a timer fired is not a spawn that read the
// line.
const waitOnStdin = (): void => {
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("close", () => process.exit(0));
  process.stdin.resume();
};

if (unterminated) {
  // The flush this row is about is the PARENT'S, not this child's: stdout's queued `end` is what
  // lets the reader hand over a final line that ended without a newline. The parent only receives
  // that `end` once this child has no reason left to run — a child that resumed its stdin is
  // waiting on a command that will never come, so it sits with the pipe open and the parent sits to
  // its bound. So the unterminated child touches NO stdin at all and keeps no handle open: the event
  // loop empties, and the runtime closes the write side, which is what a real `pi` whose stdin ended
  // does. Nothing here closes `process.stdout` either — that `end` is the event under test, and a
  // fixture that raises it itself would only be proving the fixture.
  //
  // The timer is a bound, not the mechanism: a runtime that kept the loop alive on some handle we
  // did not open would otherwise leave this child running past the row's patience.
  setTimeout(() => process.exit(0), 250);
} else {
  waitOnStdin();
}

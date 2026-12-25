/**
 * stdout-line-split — the one line rule for a child's stdout: split on `\n`, on nothing else, decode
 * the stream as ONE sequence, and keep what is un-terminated inside a bound.
 *
 * The dispatch pump (`spawn-inflight.ts`) read its child's stdout through node's `readline`, whose
 * line terminator list is not `\n` alone: under bun — which is what runs `bin/pi-rukas-headless`, so
 * every headless cycle — it also ends a line at U+2028 LINE SEPARATOR, U+2029 PARAGRAPH SEPARATOR and
 * U+0085 NEXT LINE. JSON leaves all three raw inside a string value (they are not among the
 * characters `JSON.stringify` escapes), and a child prints the file contents it read, so a single
 * such character split the event line in two: neither half parses, so the line's `agent_end` never
 * arrived, stdin was never closed, and the spawn sat until its bound killed a child that had already
 * answered. Node splits the same stream correctly, which is why the fault was headless-only and why
 * an offline test on node could never have seen it.
 *
 * The rule is the one-shot rpc pump's (`rpc-oneshot-child.ts`, #2776), restated here as one module
 * because that pump keeps the whole stream in a byte ring for its caller's reader while this pump
 * needs only the lines: what the two share is the splitter, and what they differ on is what they do
 * with the bytes. Its contract, in the order the code applies it:
 *
 *   - **`\n` is the only terminator.** The three separators above are bytes of a UTF-8 string, and
 *     a dispatch must be able to print them;
 *   - **the stream is decoded as one sequence.** A pipe hands the parent a chunk boundary wherever
 *     its buffer ended, which can be the middle of a multi-byte character, and each character
 *     U+2028, U+0085 and every CJK or emoji the child echoed is 3 or 4 bytes wide. Decoding each
 *     chunk on its own replaces both halves of such a character with U+FFFD: the line still parses
 *     and the answer is wrong, which is worse than the tear this module exists to prevent. One
 *     stateful decoder per reader carries a partial sequence to the next chunk, which is what
 *     `readline`'s own decoder did;
 *   - **the buffer is bounded.** What is bounded is the UNTERMINATED remainder — the text after the
 *     last `\n` the reader has SCANNED — measured in UTF-16 code units, the same bound the one-shot
 *     pump puts on its own scanner. The clip runs after the scan, so a line the child terminated is
 *     handed over whole however big it is: the bound is a MEMORY rule and is never a line-length
 *     limit. Past it the newest bound-worth of the remainder is kept and the older bytes are given
 *     up, so a stream that never emits a newline cannot grow the parent for as long as the child
 *     lives;
 *   - **`\r` is data, except immediately before a terminator.** That is what `readline`'s default did
 *     and what every caller's `JSON.parse` was written against: a CRLF stream parsed, and a lone
 *     `\r` line became empty — the handler's early return, not a parse failure. The clip cannot
 *     change that: it only ever runs on the un-terminated remainder, so a `\r` it leaves at the head
 *     of the window is a byte whose `\n` has not arrived, and the scan below applies the same rule
 *     to it when it does.
 *
 * The two honest losses are the bound's, and the one-shot pump states them the same way: a final
 * `agent_end` longer than the bound, and an `agent_end` glued behind a longer-than-bound run of
 * newline-free bytes so the start of its line is what the window gave up. Either leaves the line
 * unread, the completion unfired, and the child to its caller's bound.
 */

import { StringDecoder } from "node:string_decoder";

/** How much of the UNTERMINATED remainder the pump holds: the newest text after the last `\n` it has
 *  scanned, counted in UTF-16 code units. Past it the older text is given up, which is what stops a
 *  child that streams without ever writing a newline from growing the parent for its whole life.
 *  Below the bound nothing is ever given up, and the clip runs after the scan, so a line the child
 *  terminated is handed over whole: the bound is never a line-length limit for a terminated line.
 *
 *  It must hold the longest line pi writes, which arrives in many reads: the final `agent_end` carries
 *  every message of its segment, several megabytes for a long session. At 1 MiB that line lost its
 *  start, the completion never fired, and the finished child idled to its time bound. */
export const MAX_UNTERMINATED_LINE_CHARS = 32 * 1024 * 1024;

/**
 * A bounded `\n`-only line reader over one child's stdout.
 *
 * The pump (`spawn-inflight.ts`) owns what a line MEANS; this owns where one ENDS. `onLine` is
 * called once per terminated line, in order, with the trailing `\r` removed and nothing else
 * changed; `close` stops the stream's listeners, which the spawn's `finally` calls so a child that
 * lingers after `exit` (a grandchild holding the pipe) cannot keep the reader and its callback alive
 * past the spawn that made them. A child with no stdout (the handle is null before the pipes are up)
 * simply never pumps, which is the same shape the readline interface had.
 */
export function attachNewlineLineReader(
  stdout: NodeJS.ReadableStream | null | undefined,
  onLine: (line: string) => void,
  opts: {
    /** Called with the byte length of every read the stream handed the reader, before any line was
     *  cut from it. Production has no use for it; a test that must prove the pipe really tore a line
     *  at a given offset cannot ask `onLine` (one entry per completed line says nothing about reads)
     *  and must not hang its own `data` listener beside the reader's, because a listener the stream
     *  did not expect is observed to change whether the queued `end` is delivered. */
    witness?: (bytes: number) => void;
    /** Called once the stream has ended and the final line, if any, has been handed to `onLine`.
     *  It is the reader's own word for "no more bytes will come", which is what a caller waiting to
     *  close a child's stdin needs: closing it on the last LINE races the last read. */
    onEnd?: () => void;
  } = {},
): { close: () => void } {
  let pending = "";
  // One decoder per reader, for the whole life of the stream: it is what lets a character whose
  // bytes straddle two pipe reads reach `onLine` as the character the child wrote.
  const decoder = new StringDecoder("utf8");
  const handleData = (d: Buffer | string): void => {
    opts.witness?.(typeof d === "string" ? Buffer.byteLength(d, "utf8") : d.length);
    const text = typeof d === "string" ? d : decoder.write(d);
    pending += text;
    // `pending` holds no `\n` between reads, so a read without one has nothing to hand over: a line of
    // many reads is searched once, at its end, and not again from its start on every read.
    if (text.includes("\n")) scan();
    // The clip is on the un-terminated remainder and runs AFTER the scan above: everything the scan
    // did not hand over is text whose `\n` has not arrived, so clipping it gives up nothing a
    // completed line needed. Clipping before the scan would cut a line the child had finished.
    if (pending.length > MAX_UNTERMINATED_LINE_CHARS) {
      pending = pending.slice(-MAX_UNTERMINATED_LINE_CHARS);
    }
  };
  const scan = (): void => {
    let nl = pending.indexOf("\n");
    while (nl >= 0) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      // A `\r` here is the byte before the terminator, so it is part of the terminator rather than
      // of the line — the CRLF a stream on a Windows-ish pipeline writes. A `\r` anywhere else in the
      // line stays, because it is a byte of the child's output and not this reader's business.
      onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      nl = pending.indexOf("\n");
    }
  };
  const handleEnd = (): void => {
    // The stream is over, so no further byte can arrive to complete a sequence the last read left
    // half-read: whatever the decoder is still holding is part of the final line, not a prefix.
    pending += decoder.end();
    // A final line with no newline is still a line the child wrote: an unbuffered child can write
    // its last event and exit in one flush, and dropping the remainder would lose it.
    if (pending !== "") {
      const line = pending.endsWith("\r") ? pending.slice(0, -1) : pending;
      pending = "";
      onLine(line);
    }
    opts.onEnd?.();
  };
  stdout?.on("data", handleData);
  stdout?.on("end", handleEnd);
  return {
    close: () => {
      stdout?.off("data", handleData);
      stdout?.off("end", handleEnd);
      pending = "";
    },
  };
}

/**
 * stdout-line-split — the one line rule for a child's stdout: split on `\n`, on nothing else, and
 * keep what is un-terminated inside a bound.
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
 *   - **the buffer is bounded.** What is bounded is the UNTERMINATED remainder — the bytes after the
 *     last `\n` — measured in UTF-16 code units, the same bound the one-shot pump puts on its own
 *     scanner. Below it a completed line is scanned whole; past it the newest bound-worth is kept and
 *     the older bytes are given up, so a stream that never emits a newline cannot grow the parent for
 *     as long as the child lives. The bound is a MEMORY rule and changes no control flow: a line that
 *     arrives complete is handed over whole however much padding preceded it.
 *   - **`\r` is data, except immediately before a terminator.** That is what `readline`'s default did
 *     and what every caller's `JSON.parse` was written against: a CRLF stream parsed, and a lone
 *     `\r` line became empty — the handler's early return, not a parse failure.
 *
 * The two honest losses are the bound's, and the one-shot pump states them the same way: a final
 * `agent_end` longer than the bound, and an `agent_end` glued behind a longer-than-bound run of
 * newline-free bytes so the start of its line is what the window gave up. Either leaves the line
 * unread, the completion unfired, and the child to its caller's bound.
 */

/** How much of the UNTERMINATED remainder the pump holds: the newest bytes after the last `\n` it
 *  has read, counted in UTF-16 code units. Past it the older bytes are given up, which is what stops
 *  a child that streams without ever writing a newline from growing the parent for its whole life.
 *  Below the bound nothing is ever given up, so a completed line is scanned whole — the bound is
 *  never a line-length limit for a line the child terminated. */
export const MAX_UNTERMINATED_LINE_BYTES = 1024 * 1024;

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
): { close: () => void } {
  let pending = "";
  const handleData = (d: Buffer): void => {
    pending += d.toString("utf8");
    // The clip is on the un-terminated remainder only: everything before the last `\n` is about to
    // be handed over as lines, so clipping after the scan would cut a line the child completed.
    if (pending.length > MAX_UNTERMINATED_LINE_BYTES) {
      pending = pending.slice(-MAX_UNTERMINATED_LINE_BYTES);
    }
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
    // A final line with no newline is still a line the child wrote: an unbuffered child can write
    // its last event and exit in one flush, and dropping the remainder would lose it.
    if (pending !== "") {
      const line = pending.endsWith("\r") ? pending.slice(0, -1) : pending;
      pending = "";
      onLine(line);
    }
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

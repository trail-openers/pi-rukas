#!/usr/bin/env bun
/**
 * lib/rpc-oneshot-volume — the volume fixtures the `rpc-oneshot-child` pump suite
 * drives its ring and line buffer with.
 *
 * Lives in `lib/` and never runs on its own: the CI glob only runs `test-*.ts`, and a
 * fixture that ran its own cases would report someone else's verdict. It sits beside
 * the pump's other test fixture (`lib/rpc-eof-stub.ts`, the child side) for the same
 * reason: the bytes a pump is judged on are one recipe, and a suite that spelled it
 * out inline could not also stay under the module-size gate (AGENTS §12).
 */

import type { PassThrough } from "node:stream";
import { attachAgentEndStdinClose } from "../../src/rpc-oneshot-child.ts";
import { drain, fakeChild } from "./rpc-oneshot-child-fixture.ts";

/** The rpc line a chunk of the volume is made of: a well-formed event of exactly
 *  `bytes`, so the pump can terminate and read every byte of it. An rpc stream is
 *  newline-delimited JSON, and a line the pump cannot terminate is a line it can never
 *  read — which is why the volume is lines rather than a byte blob. The pad makes the
 *  line `bytes` INCLUDING its newline, so a byte total a row asserts on is a fixed
 *  number and not one that drifts with the sequence number's digit count. */
export function fillerLine(bytes: number, seq: number): string {
  const overhead = Buffer.byteLength(
    JSON.stringify({ type: "message_update", seq, pad: "" }),
    "utf8",
  );
  return `${JSON.stringify({ type: "message_update", seq, pad: "x".repeat(bytes - overhead - 1) })}\n`;
}

/** A stream of exactly `bytes`, arriving in reads of exactly `chunkBytes` (the last
 *  one carrying the remainder): a raw run, not rpc lines, for the arms that measure the
 *  bounds themselves rather than the line rule. A pipe hands the parent the child's
 *  stream in reads this size, and a row that wrote the whole volume in one call would be
 *  measuring Node's own chunking of one write instead of the pump's ring. */
export function writeChunksOf(
  out: PassThrough,
  bytes: number,
  chunkBytes: number,
  fill: number,
): void {
  let written = 0;
  while (written < bytes) {
    const size = Math.min(chunkBytes, bytes - written);
    out.write(Buffer.alloc(size, fill));
    written += size;
  }
}

/** One pump and one past-cap volume handed to it, shared by every arm that needs only
 *  the SHAPE of such a stream: the ~4.4 MB of filler a suite of them used to write once
 *  per arm is written once. `fill` adds more for the arms that need a stream positioned
 *  against the cap; the bytes already written stay what they were. */
export async function pastCapPump(
  chunkBytes: number,
  chunksPastCap: number,
): Promise<{
  child: ReturnType<typeof fakeChild>;
  pump: ReturnType<typeof attachAgentEndStdinClose>;
  /** The newest and oldest filler lines written — the bytes the tail must end at and
   *  must have given up. */
  newest: () => string;
  oldest: () => string;
}> {
  const child = fakeChild();
  const pump = attachAgentEndStdinClose(child.child);
  const written: string[] = [];
  for (let i = 0; i < chunksPastCap; i += 1) {
    const line = fillerLine(chunkBytes, written.length);
    written.push(line);
    child.out.write(Buffer.from(line, "utf8"));
  }
  await drain();
  return {
    child,
    pump,
    newest: () => written[written.length - 1] ?? "",
    oldest: () => written[0] ?? "",
  };
}

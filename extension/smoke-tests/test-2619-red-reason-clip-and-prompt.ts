#!/usr/bin/env bun
/**
 * #2619 — the red reason's clip keeps the tail.
 *
 * `clipReason` used to keep the head and drop the tail of a verify red. One pytest run prints
 * its warnings summary first and its `N failed` tally last, so a head-only clip cut exactly the
 * two things a builder needed.
 *
 * (clip)       the shared clip keeps head AND tail with an elision marker between, bounded by
 *              one constant for each half, the tail the larger; short text comes back untouched
 */
import { RED_REASON_CLIP, RED_REASON_TAIL_CLIP, clipReason } from "../src/lean/verify-deps.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ test-2619-red-reason-clip-and-prompt.ts: ${msg}`);
    exit = 1;
  }
}

// -------------------------------------------------------------------- (clip)
{
  assert(
    RED_REASON_TAIL_CLIP > 0 && RED_REASON_TAIL_CLIP <= RED_REASON_CLIP,
    `(clip) the tail bound is a positive number no larger than the whole (${String(RED_REASON_TAIL_CLIP)} <= ${String(RED_REASON_CLIP)})`,
  );
  const head = "H".repeat(RED_REASON_CLIP);
  const tail = "T".repeat(RED_REASON_TAIL_CLIP);
  const clipped = clipReason(`${head}MIDDLE${tail}`);
  assert(clipped.includes("H"), "(clip) the head of the reason survives");
  assert(clipped.includes("T"), "(clip) the tail of the reason survives — the half a head-only clip dropped");
  assert(!clipped.includes("MIDDLE"), "(clip) what was cut is marked, not silently absent");
  assert(clipped.includes("…"), "(clip) an elision marker sits between the halves");
  assert(
    clipped.length <= RED_REASON_CLIP,
    `(clip) the whole stays inside the bound the prompt is sized for (${String(clipped.length)} <= ${String(RED_REASON_CLIP)})`,
  );
  const keptTail = clipped.slice(clipped.indexOf("…") + 1);
  assert(
    keptTail.length >= tail.length - 8,
    `(clip) the tail half keeps the tail's worth of it (${String(keptTail.length)} of ${String(tail.length)})`,
  );
  for (const short of ["", "one clause", "x".repeat(RED_REASON_CLIP)]) {
    assert(clipReason(short) === short, `(clip) text within the bound comes back byte-identical (${String(short.length)} chars)`);
  }
}

console.log(`\nexit ${String(exit)}`);
process.exit(exit);

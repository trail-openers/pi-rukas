#!/usr/bin/env bun
/**
 * #2782 — the segment accumulator is bounded, and says when it stopped.
 *
 * The accumulator used to retain every `agent_end` of the dispatch and re-flatten all
 * of them for the collapse, which is quadratic in the child's stream and retained the
 * child's whole argument text for a result whose job is to list calls. It now folds
 * each segment as it arrives and keeps only the call list, the joined rows and the
 * final non-retrying segment, under two retention budgets (`SEGMENT_MAX_CALLS`,
 * `SEGMENT_MAX_BYTES`).
 *
 * The rules this file pins:
 *   (i1) a pathological stream stops at the budget — nothing is evicted silently, the
 *        calls and rows kept so far are kept, and the result says `toolUsesTruncated`;
 *   (i2) an ordinary stream is complete, and the key is ABSENT rather than false — a
 *        reader must tell "nothing was lost" from "we did not look";
 *   (i3) the single-segment golden stays byte-identical, which is the same invariant
 *        from the other side: an untruncated dispatch's result is exactly what it was
 *        before the budget existed.
 *
 * The stream is built in memory (as a child would print it) at a size no honest
 * dispatch reaches, so the assertion is on what the accumulator RETAINED, not on the
 * process: the fixture's own strings are this test's allocation.
 */

import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import {
  SEGMENT_MAX_BYTES,
  SEGMENT_MAX_CALLS,
  collapseDispatch,
  createDispatchSegments,
} from "../src/spawn-segments.ts";
import { END, call, canonical, result, said } from "./fixtures/segment-events-2782.ts";

const SELF = "test-retried-request-retention-2782.ts";
let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${SELF}: ${msg}`);
    exit = 1;
  }
}

/** Fold every segment of the stream, the way the spawn's pump does. */
function fold(events: readonly PiJsonEvent[]): ReturnType<typeof createDispatchSegments> {
  const segments = createDispatchSegments();
  for (const e of events) segments.observe(e);
  return segments;
}

// ── (i1) the pathological stream stops at the budget ─────────────────────────────

{
  const SEGMENTS = 3000;
  const pad = "x".repeat(100 * 1024);
  const events: PiJsonEvent[] = [];
  for (let i = 0; i < SEGMENTS; i++) {
    events.push(
      END(
        [
          call(`call-${i}`, "write", { path: `src/${i}.ts`, content: pad }),
          result(`call-${i}`, "write", false, "ok"),
        ],
        true,
      ),
    );
  }
  events.push(END([said("Wrote them all.")]));

  const heapBefore = process.memoryUsage().heapUsed;
  const started = Date.now();
  const segments = fold(events);
  const set = segments.calls();
  const elapsedMs = Date.now() - started;
  const heapGrew = process.memoryUsage().heapUsed - heapBefore;

  assert(
    set.truncated === true,
    "(i1) a stream past the retention budget is reported as truncated",
  );
  assert(
    set.toolUses.length < SEGMENTS && set.toolUses.length > 0,
    `(i1) the fold stopped at the budget instead of keeping all ${String(SEGMENTS)} (kept ${String(set.toolUses.length)})`,
  );
  assert(
    set.toolUses.length <= SEGMENT_MAX_CALLS,
    `(i1) and never past its call ceiling of ${String(SEGMENT_MAX_CALLS)} (kept ${String(set.toolUses.length)})`,
  );
  const retained = set.toolUses.reduce((sum, tu) => {
    const args = (tu as { arguments?: unknown }).arguments;
    return sum + (typeof args === "string" ? args.length : JSON.stringify(args ?? "").length);
  }, 0);
  assert(
    retained <= SEGMENT_MAX_BYTES,
    `(i1) retained argument text stays within its ${String(SEGMENT_MAX_BYTES)}-byte ceiling (kept ${String(retained)})`,
  );
  assert(
    set.toolResults.length > 0 && set.toolResults.length <= set.toolUses.length,
    `(i1) rows stay a subset of the listed calls when the budget bites (${String(set.toolResults.length)} rows for ${String(set.toolUses.length)} calls)`,
  );
  // A linear pass over the child's stream; the shape this replaces re-read the whole
  // stream at every retry boundary.
  assert(
    elapsedMs < 30_000,
    `(i1) and folding the whole stream took ${String(elapsedMs)}ms, not a re-read per segment`,
  );
  // Generous: the fixture's own ~300 MB of strings is this test's allocation and GC may
  // not have collected it; the retained ~32 MB plus working set must stay well under a
  // gigabyte, which is where the unbounded shape ran out of room.
  assert(
    heapGrew < 1024 * 1024 * 1024,
    `(i1) heap growth for the pathological stream stayed bounded (${String(Math.round(heapGrew / 1024 / 1024))} MB)`,
  );
  // The bit rides on the dispatch result, and only there, and only in this case.
  const r = collapseDispatch(segments, null, "developer", 10, 0, "");
  assert(
    r.toolUsesTruncated === true && r.toolUses.length === set.toolUses.length,
    `(i1) and the collapse carries the mark alongside the retained calls (${String(r.toolUses.length)})`,
  );
}

// ── (i2) an ordinary stream is complete and unmarked ─────────────────────────────

{
  const events = [
    END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "a.ts")], true),
    END([call("call-2", "read", { path: "a.ts" }), result("call-2", "read", false, "code")]),
    END([said("Done.")]),
  ];
  const segments = fold(events);
  const set = segments.calls();
  assert(
    set.truncated === false && set.toolUses.length === 2,
    `(i2) an ordinary stream is complete and unmarked (truncated=${String(set.truncated)}, ${String(set.toolUses.length)} calls)`,
  );
  const r = collapseDispatch(segments, null, "developer", 10, 0, "");
  assert(
    Object.prototype.hasOwnProperty.call(r, "toolUsesTruncated") === false,
    `(i2) and its dispatch result carries no truncation key at all (got ${String(r.toolUsesTruncated)})`,
  );
}

// ── (i3) the golden of the ordinary path is untouched by the budget ──────────────

{
  // Read from the same committed golden the sibling suite compares against: the
  // retention work must not be visible in a result that never approached it.
  const { readFileSync } = await import("node:fs");
  const messages = [
    call("call-1", "bash", { command: "ls" }),
    result("call-1", "bash", false, "a.ts"),
    said("Reading it now.", "toolUse"),
    call("call-2", "read", { path: "src/a.ts" }),
    result("call-2", "read", true, "no such file"),
    said("The file is small."),
  ];
  const segments = fold([END(messages)]);
  const mine = collapseDispatch(segments, null, "developer", 4200, 0, "");
  const golden = readFileSync(
    `${import.meta.dirname}/fixtures/spawn-segments/golden-2782-single-segment.json`,
    "utf8",
  );
  assert(
    canonical(mine) === canonical(JSON.parse(golden)),
    `(i3) the single-segment golden still matches byte-for-byte after the budget (${canonical(mine).slice(0, 140)})`,
  );
}

process.exit(exit);

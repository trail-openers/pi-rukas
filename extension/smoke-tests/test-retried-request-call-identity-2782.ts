#!/usr/bin/env bun
/**
 * #2782 (sibling of `test-retried-request-tool-calls-2782.ts`) — which calls the
 * segment fold lists, and what it refuses to list.
 *
 * Two rules that are about the fold itself rather than about the retried dispatch:
 *
 *   (h) a tool-call id reused by a DIFFERENT call is not a merge. Providers restart
 *       tool-call ids per request, so the `call_1` before a retry and the `call_1`
 *       after it are usually two tools. Collapsing by id alone drops the later call
 *       from `toolUses` while its `toolResults` row survives — the two lists then
 *       contradict each other (`types.ts`), and a lens reader judges the surviving
 *       call's arguments (`lens-unproven-high.ts`, `work-driver-plan-calls.ts`). So
 *       id + tool name + serialised arguments is the identity, and a result joins the
 *       most recently listed of the calls it could name.
 *   (j) a malformed `agent_end` is an event with nothing in it, never a failed
 *       dispatch: the fold reads nothing and throws nothing, and the pump that calls
 *       it traces the fault and keeps the child's stream.
 *
 * Same rigs as the sibling file: the real fold for the pure rows, the real line
 * handler for the pump row, no Pi binary and no token spend.
 */

import { ChildProgress } from "../src/child-progress.ts";
import type { PiJsonEvent, PiMessage } from "../src/pi-event-shapes.ts";
import { emptyRunningState } from "../src/progress.ts";
import { InFlightTools, createStdoutLineHandler } from "../src/spawn-inflight.ts";
import { type DispatchSegments, createDispatchSegments } from "../src/spawn-segments.ts";
import {
  END,
  call,
  describeCalls,
  errored,
  names,
  result,
  said,
} from "./fixtures/segment-events-2782.ts";

const SELF = "test-retried-request-call-identity-2782.ts";
let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${SELF}: ${msg}`);
    exit = 1;
  }
}

/** Fold one dispatch's segments and hand back the accumulator — these rows judge the
 * fold itself, so they read its call set directly rather than a collapsed result. */
function fold(events: readonly unknown[]): DispatchSegments {
  const segments = createDispatchSegments();
  for (const raw of events) {
    const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as PiJsonEvent;
    if (parsed.type === "agent_end") segments.observe(parsed);
  }
  return segments;
}

// ── (h) an id reused by a different call is a different call ─────────────────────

{
  // (h1) same id, DIFFERENT tool: both listed, each result on its own call.
  const segments = fold([
    END(
      [call("call-1", "read", { path: "OTHER.ts" }), result("call-1", "read", false, "other")],
      true,
    ),
    END([
      call("call-1", "bash", { command: "make test" }),
      result("call-1", "bash", false, "green"),
    ]),
    END([said("Both ran.")]),
  ]);
  const set = segments.calls();
  assert(
    names(set.toolUses).join() === "read,bash",
    `(h1) an id reused by another tool lists BOTH calls (got ${describeCalls(set.toolUses)})`,
  );
  const byCall = set.toolResults.map((x) => `${x.toolName}:${x.text}`).join(",");
  assert(
    byCall === "read:other,bash:green",
    `(h1) and each result sits on the call it belongs to (got ${JSON.stringify(byCall)})`,
  );
}

{
  // (h2) same id, DIFFERENT arguments: two calls of one tool, two rows.
  const segments = fold([
    END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "a.ts")], true),
    END([
      call("call-1", "bash", { command: "make test" }),
      result("call-1", "bash", false, "green"),
    ]),
    END([said("Both ran.")]),
  ]);
  const set = segments.calls();
  assert(
    set.toolUses.length === 2 && names(set.toolUses).join() === "bash,bash",
    `(h2) an id reused with other arguments lists both calls (got ${describeCalls(set.toolUses)})`,
  );
  assert(
    set.toolResults.map((x) => x.text).join(",") === "a.ts,green",
    `(h2) with one row each, in the order the child received them (got ${JSON.stringify(set.toolResults.map((x) => x.text))})`,
  );
}

{
  // (h3) the join's tie-break: two kept calls share id AND name, and the result that
  // arrives for the SECOND one lands on it, not on the first that was still waiting —
  // the row the child just received answers the call the fresh request just made.
  const segments = fold([
    END([call("call-1", "bash", { command: "ls" })], true),
    END([
      call("call-1", "bash", { command: "make test" }),
      result("call-1", "bash", false, "green"),
    ]),
  ]);
  const set = segments.calls();
  assert(
    set.toolResults.length === 1 && set.toolResults[0]?.text === "green",
    `(h3) the lone result joins the newer of the two same-id calls (got ${JSON.stringify(set.toolResults)})`,
  );
  assert(
    set.toolUses.length === 2,
    `(h3) with the older call still listed as a call without a result (got ${String(set.toolUses.length)})`,
  );
}

{
  // (h4) the same id, the same name and the same arguments across a retry is ONE call
  // replayed — the arm that keeps (h1)–(h3) from over-listing: a provider that echoes
  // the assistant turn it already sent must not double the child's work.
  const line = call("call-1", "bash", { command: "make test" });
  const segments = fold([
    END([line], true),
    END([line], true),
    END([line, result("call-1", "bash", false, "green")]),
  ]);
  const set = segments.calls();
  assert(
    set.toolUses.length === 1 && set.toolResults.length === 1,
    `(h4) a byte-identical re-emission is one call with one row (calls=${String(set.toolUses.length)}, rows=${String(set.toolResults.length)})`,
  );
}

// ── (j) a malformed event is an empty event, not a failed dispatch ───────────────

{
  // `messages` is not an array, `content` is not an array, and the event itself is
  // null: the fold reads nothing and throws nothing.
  const segments = createDispatchSegments();
  let threw: string | null = null;
  try {
    segments.observe({ type: "agent_end", messages: "x" } as unknown as PiJsonEvent);
    segments.observe({
      type: "agent_end",
      messages: [{ role: "assistant", content: "y" } as unknown as PiMessage],
    } as PiJsonEvent);
    segments.observe(null as unknown as PiJsonEvent);
  } catch (err) {
    threw = String(err);
  }
  assert(threw === null, `(j) a malformed agent_end does not throw from the fold (threw ${threw})`);
  assert(
    segments.calls().toolUses.length === 0,
    `(j) and it contributes no call (got ${String(segments.calls().toolUses.length)})`,
  );
}

{
  // (j2) and the pump keeps its child: an accumulator that throws on one line must
  // cost a trace, not the child's whole event stream. Driven through the REAL line
  // handler, which is where the fold's try/catch lives — so the row is about the
  // boundary spawn actually runs, not about a copy of it. The fault fires on the
  // FIRST line; the segment after it still reaches the fold, and the done-detection
  // seam still fires.
  const faulty = createDispatchSegments();
  const realObserve = faulty.observe;
  let seen = 0;
  let doneCalls = 0;
  const segments: DispatchSegments = {
    ...faulty,
    observe: (event: PiJsonEvent) => {
      seen += 1;
      if (seen === 1) throw new Error("deliberate accumulator fault");
      realObserve(event);
    },
  };
  const handle = createStdoutLineHandler({
    start: Date.now(),
    inFlightTools: new InFlightTools(),
    childProgress: new ChildProgress(),
    appendStderr: () => undefined,
    runningState: emptyRunningState("developer"),
    caps: {} as Parameters<typeof createStdoutLineHandler>[0]["caps"],
    budgetProgress: {} as Parameters<typeof createStdoutLineHandler>[0]["budgetProgress"],
    onAgentEnd: () => {
      doneCalls += 1;
    },
    observeSegment: segments.observe,
  });
  const first = handle(JSON.stringify(END([call("call-1", "bash", { command: "ls" })], true)));
  const second = handle(JSON.stringify(END([call("call-2", "read", { path: "a.ts" })])));
  assert(
    first.kind === "agent_end" && second.kind === "agent_end",
    `(j2) a throwing fold does not stop the handler parsing later lines (kinds ${first.kind}/${second.kind})`,
  );
  assert(
    doneCalls === 1,
    `(j2) and done-detection still sees the non-retrying segment (fired ${String(doneCalls)}x)`,
  );
  assert(
    segments.calls().toolUses.length === 1 && names(segments.calls().toolUses).join() === "read",
    `(j2) with only the surviving segment's call folded in (got ${describeCalls(segments.calls().toolUses)})`,
  );
}

process.exit(exit);

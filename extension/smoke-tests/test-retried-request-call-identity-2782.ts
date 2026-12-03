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

{
  // (h5) the join's name half, from the other side: same id, same arguments, a
  // DIFFERENT tool, and only the later turn carries a result. The row belongs to the
  // call it answers, so it must not be filed against the earlier call that merely
  // shares the id — which is what a join on id alone does, and what a fold that left
  // the tool name out of the identity collapses into.
  const segments = fold([
    END([call("call-1", "read", { path: "a.ts" })], true),
    END([call("call-1", "bash", { path: "a.ts" }), result("call-1", "bash", false, "green")]),
    END([said("done")]),
  ]);
  const set = segments.calls();
  assert(
    names(set.toolUses).join() === "read,bash",
    `(h5) two tools behind one id with the same arguments are two calls (got ${describeCalls(set.toolUses)})`,
  );
  assert(
    set.toolResults.length === 1 &&
      set.toolResults[0]?.toolName === "bash" &&
      set.toolResults[0]?.text === "green",
    `(h5) and its result is filed on the bash call, not the read call it also names (got ${JSON.stringify(set.toolResults)})`,
  );
}

{
  // (h6) two tools behind one id, one result each: each call gets its own row, in the
  // order the child received them. A ledger that keyed on id alone would keep one.
  const segments = fold([
    END([call("c1", "read", { path: "a.ts" }), result("c1", "read", false, "code")], true),
    END([call("c1", "write", { path: "a.ts" }), result("c1", "write", false, "written")]),
    END([said("done")]),
  ]);
  const set = segments.calls();
  assert(
    set.toolResults.map((r) => `${r.toolName}:${r.text}`).join(",") === "read:code,write:written",
    `(h6) each tool behind the shared id keeps its own row (got ${JSON.stringify(set.toolResults.map((r) => `${r.toolName}:${r.text}`))})`,
  );
}

{
  // (h7) the id half of the identity: two calls that differ ONLY in id are two calls,
  // each with its own result. A fold that keyed on name and arguments alone — or on
  // "have I seen this id at all" — collapses them and leaves one of the two rows
  // unfiled, which is the same `toolUses` / `toolResults` contradiction (h1) fixes.
  const segments = fold([
    END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "one")], true),
    END([call("call-2", "bash", { command: "ls" }), result("call-2", "bash", false, "two")]),
    END([said("done")]),
  ]);
  const set = segments.calls();
  assert(
    set.toolUses.length === 2 && set.toolResults.map((r) => r.text).join(",") === "one,two",
    `(h7) the same call twice under two ids is two calls with two rows (calls=${String(set.toolUses.length)}, rows=${JSON.stringify(set.toolResults.map((r) => r.text))})`,
  );
}

{
  // (h8) the id is part of the identity, not just a lookup key: one id reused by two
  // calls of the same tool and the same arguments, each answered. Keying the fold on
  // "id seen before" (rather than on id + name + arguments) lists one call and files
  // both results against it — so `toolUses` says one call ran and `toolResults` says
  // two things happened, the exact contradiction this finding reported.
  const segments = fold([
    END([call("call-1", "bash", { command: "ls" })], true),
    END([call("call-1", "bash", { command: "ls" })], true),
    END([
      call("call-1", "bash", { command: "ls" }),
      result("call-1", "bash", false, "first"),
      result("call-1", "bash", false, "second"),
    ]),
  ]);
  const set = segments.calls();
  assert(
    set.toolUses.length === 1,
    `(h8) the replayed call is one entry however many segments carry it (got ${String(set.toolUses.length)})`,
  );
  assert(
    set.toolResults.length <= set.toolUses.length,
    `(h8) and the rows never outnumber the calls, whichever key the fold joined on (calls=${String(set.toolUses.length)}, rows=${String(set.toolResults.length)})`,
  );
}

{
  // (h9) a nested (`codemode`) reporter call is not lost by the join. Pi records a
  // call another tool made on the PARENT's `toolResult`, never as an assistant block,
  // so the fold cannot see it — `collapseEvents` owns that credit (#2618). The
  // accumulator replaces `toolUses`, so the nested rows are read off the final
  // segment through the same helper the single-segment collapse uses: a joined run
  // and a one-segment run list the same calls.
  const codemodeTurn = (): PiMessage => ({
    role: "assistant",
    stopReason: "toolUse",
    content: [{ type: "toolCall", id: "cm-1", name: "codemode", arguments: { code: "x" } }],
  });
  const codemodeResult = (): PiMessage => ({
    role: "toolResult",
    toolCallId: "cm-1",
    toolName: "codemode",
    isError: false,
    content: [{ type: "text", text: "ok" }],
    nestedCalls: {
      complete: true,
      calls: [
        {
          id: "cm-1/1",
          name: "submit_tests",
          arguments: { tests: [{ name: "t" }] },
          status: "ok",
        },
      ],
    },
  });
  const messages = [codemodeTurn(), codemodeResult(), said("submitted")];
  const segments = fold([END(messages)]);
  const set = segments.calls();
  assert(
    names(set.toolUses).join() === "codemode,submit_tests",
    `(h9) the nested reporter call survives the join, after its parent (got ${names(set.toolUses)})`,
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

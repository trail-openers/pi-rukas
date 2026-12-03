#!/usr/bin/env bun
/**
 * #2782 — a retried child request drops earlier tool calls from the dispatch result.
 *
 * Pi's `runAgentLoopContinue` starts each in-process retry with a NEW message list,
 * so every `agent_end` carries only its own segment, and `spawn.ts` keeps the last of
 * them. Before the fix `collapseEvents` saw one segment only: a call made before the
 * retry was absent from `DispatchResult.toolUses`, and a child's calls that lived in
 * an earlier segment went unreported entirely.
 *
 * Every row here drives the REAL collapse path through the REAL spawn: a child
 * substituted by `PI_ENSEMBLE_PI_BIN` prints the JSONL lines of one dispatch and
 * behaves about its stdin the way the pinned pi's rpc mode does (`lib/rpc-eof-stub.ts`
 * — the existing rig, so no new one), and the assertions read the `DispatchResult` the
 * spawn built. No pi binary, no model, no token spend.
 *
 * The rules this file pins (the issue's decisions):
 *   (a) a call made before a retry is listed, together with the calls after it;
 *   (b) so is a call whose result only ever appeared in a LATER segment — the case the
 *       issue measured as `toolUses` empty with `ok` true;
 *   (c) a dispatch with no retry collapses exactly as the same events through
 *       `collapseEvents` alone, and matches the golden captured from `origin/main`
 *       before the change;
 *   (d) `text` stays the FINAL segment's text — a verdict line a retry superseded
 *       never becomes the answer;
 *   (e) a call pi re-emits in two consecutive segments' message lists is listed once;
 *   (f) a call whose result never arrived is a listed call with no result row — the
 *       shape the collapse already gives a resultless call, not a new one;
 *   (g) the counts stay the live path's: `reconcileObservedCounts` agrees with what the
 *       result lists.
 *
 * A `willRetry` segment is deliberately NOT a source of calls: pi replays that turn
 * with a new message list, so a call the child was still deciding to make is not one
 * it made. The rows that need a call kept across a retry therefore state the result
 * in a later, non-retrying segment — which is what a real retry looks like, since pi
 * re-emits the assistant turn together with its tool results.
 */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { emptyRunningState, ingestEvent } from "../src/progress.ts";
import type { PiJsonEvent, PiMessage } from "../src/pi-event-shapes.ts";
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { reconcileObservedCounts } from "../src/spawn-support.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { createRpcStubStage, type StubConfig } from "./lib/rpc-eof-stub.ts";

// The child is the rpc stub, never a Pi process, but the dispatch reaches the real
// `child_process.spawn` seam the offline suite forbids by default.
process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";

const SELF = "test-retried-request-tool-calls-2782.ts";
let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${SELF}: ${msg}`);
    exit = 1;
  }
}

const stage = createRpcStubStage("retried-2782");
const TREE = mkdtempSync(path.join(tmpdir(), "retried-2782-tree-"));
// The child's git view is the fixture's, not the host's (#1145), and the stub child
// runs git the way a real child does.
const CHILD_ENV = gitTestEnv();

/**
 * One dispatch of the real spawn path whose child prints `cfg.stdoutLines`. The stub
 * prints them the moment the prompt lands and exits when the spawn closes stdin, so
 * the segments reach the pump in the order a real child's do.
 */
async function dispatch(cfg: StubConfig) {
  stage.installStub(cfg);
  return spawnSpecialist(
    { role: "developer", prompt: "answer it", cwd: TREE },
    // A literal `env:` — the child of a git-touching fixture inherits the isolated
    // git view rather than the host's (#1145).
    { env: CHILD_ENV },
  );
}

const linesOf = (events: readonly unknown[]): string[] => events.map((e) => JSON.stringify(e));

// ── The shapes Pi emits ─────────────────────────────────────────────────────────

function call(id: string, name: string, args: Record<string, unknown>): PiMessage {
  return {
    role: "assistant",
    model: "test-model",
    provider: "test",
    api: "anthropic-messages",
    stopReason: "toolUse",
    usage: { input: 10, output: 5 },
    content: [{ type: "toolCall", id, name, arguments: args }],
  } as PiMessage;
}

function result(id: string, name: string, isError: boolean, text: string): PiMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: name,
    isError,
    content: [{ type: "text", text }],
  } as PiMessage;
}

function said(text: string, stopReason = "end_turn"): PiMessage {
  return {
    role: "assistant",
    model: "test-model",
    provider: "test",
    api: "anthropic-messages",
    stopReason,
    usage: { input: 2, output: 3 },
    content: [{ type: "text", text }],
  } as PiMessage;
}

/** A 429 the way pi-ai's providers record one: a synthetic assistant turn whose stop
 * reason is `error`, whose content is empty, and whose message names the status. */
function errored(message: string): PiMessage {
  return {
    role: "assistant",
    model: "test-model",
    provider: "test",
    stopReason: "error",
    errorMessage: message,
    content: [],
  } as PiMessage;
}

const END = (messages: PiMessage[], willRetry?: boolean): PiJsonEvent =>
  ({
    type: "agent_end",
    messages,
    ...(willRetry === undefined ? {} : { willRetry }),
  }) as PiJsonEvent;

/** The names on `toolUses`, in order — the shape every reader walks. */
function names(toolUses: readonly unknown[]): string[] {
  return toolUses.map((tu) => (tu as { name?: string }).name ?? "");
}

/** The ids on `toolResults`, in order. */
function rows(r: { toolResults?: Array<{ toolCallId: string }> }): string {
  return (r.toolResults ?? []).map((x) => x.toolCallId).join();
}

/**
 * The segment accumulator and the collapse that consumes it, resolved through
 * `require` rather than a static import so this file also runs against a src tree
 * that has no `spawn-segments.ts` at all. That is not a convenience: the red-first
 * baseline of this suite is the same test over the UNMODIFIED `origin/main` src, and
 * a static import of the new module would fail to resolve there and say nothing
 * about the defect. On the base the fallback below reproduces exactly what
 * `spawn.ts` did before #2782 — keep the last `agent_end`, hand it to
 * `collapseEvents` — so the rows that pin the lost calls are red for the reason the
 * issue states, and the rows that pin today's shape (c)/(f) stay green there.
 */
type Segments = {
  observe: (event: PiJsonEvent) => void;
  finalAgentEnd: () => PiJsonEvent | null;
  calls: () => { toolUses: unknown[]; toolResults: NonNullable<DispatchResultsOf> };
  observed: () => number;
};
type DispatchResultsOf = ReturnType<typeof collapseEvents>["toolResults"];

const segmentsModule: { collapseDispatch: typeof import("../src/spawn-segments.ts").collapseDispatch; createDispatchSegments: typeof import("../src/spawn-segments.ts").createDispatchSegments } | null = (() => {
  try {
    // `require.resolve` first so a missing module throws HERE, where the fallback
    // catches it, rather than at Bun's module-graph step before this file runs.
    require.resolve("../src/spawn-segments.ts");
    return require("../src/spawn-segments.ts") as typeof import("../src/spawn-segments.ts");
  } catch {
    return null;
  }
})();

/** The base's own collapse: one slot for the last `agent_end`, one for the last
 * assistant `message_end`, and no knowledge of any earlier segment. */
function baseSegments(): Segments {
  let last: PiJsonEvent | null = null;
  let count = 0;
  return {
    observe: (event) => {
      count += 1;
      if (event.willRetry !== true) last = event;
    },
    finalAgentEnd: () => last,
    calls: () => ({ toolUses: [], toolResults: [] }),
    observed: () => count,
  };
}

function createSegments(): Segments {
  return segmentsModule === null ? baseSegments() : segmentsModule.createDispatchSegments();
}

function collapse(
  segments: Segments,
  lastAssistantMessageEnd: PiJsonEvent | null,
  role: string,
  ms: number,
  exitCode: number | null,
  stderr: string,
): ReturnType<typeof collapseEvents> {
  if (segmentsModule !== null) {
    return segmentsModule.collapseDispatch(segments, lastAssistantMessageEnd, role, ms, exitCode, stderr);
  }
  // The pre-#2782 wiring, verbatim in shape: `spawn.ts` passed the last segment and
  // nothing else.
  return collapseEvents(segments.finalAgentEnd(), lastAssistantMessageEnd, role, ms, exitCode, stderr);
}

/** The pump, driven the way `spawn.ts` drives it: every `agent_end` reaches the
 * accumulator in arrival order and the last assistant `message_end` the fallback slot.
 * For the rows that judge the collapse alone, with no process involved. */
function pump(events: readonly unknown[]): {
  segments: Segments;
  lastAssistantMessageEnd: PiJsonEvent | null;
} {
  const segments = createSegments();
  let lastAssistantMessageEnd: PiJsonEvent | null = null;
  for (const raw of events) {
    const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as PiJsonEvent;
    if (parsed.type === "agent_end") segments.observe(parsed);
    else if (parsed.type === "message_end" && parsed.message?.role === "assistant") {
      lastAssistantMessageEnd = parsed;
    }
  }
  return { segments, lastAssistantMessageEnd };
}

try {
  // ── (a) a call, then a 429 pi retries, then the closing call and the answer ────

  {
    const events = [
      END([call("call-1", "bash", { command: "ls" })], true),
      END([errored("429 too many requests")], true),
      END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "a.ts")], true),
      END([call("call-2", "read", { path: "src/a.ts" }), result("call-2", "read", false, "code")]),
      END([said("All green.")]),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events) });
    assert(
      names(r.toolUses).join() === "bash,read",
      `(a) the call made BEFORE the retry is listed with the one after it (got ${JSON.stringify(names(r.toolUses))})`,
    );
    assert(
      rows(r) === "call-1,call-2",
      `(a) with both results joined by id, from the segments they arrived in (got ${JSON.stringify(rows(r))})`,
    );
    assert(
      (r.toolResults ?? []).every((x) => x.isError === false),
      "(a) and each row carries the isError its own result recorded",
    );
    assert(r.text.includes("All green."), "(a) the final text is the reply after the retry");
    assert(r.ok === true, "(a) a retry the child recovered from is a successful dispatch");
  }

  // ── (b) a call answered in a later segment, and a run that ENDS on the retry ───
  //
  // Both are the issue's second measurement: a dispatch whose last thing on the
  // stream was a retrying `agent_end` — pi was about to retry, and the run ended
  // there — reported `toolUses: []` with `ok: true`, because the only segment with
  // calls in it was one pi kept replaying. `exitOnEnd: false` is the stub being that
  // child: still mid-retry when the parent closes stdin, so the spawn's own done
  // -detection never fires and the collapse sees no final segment at all.

  {
    const events = [
      END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "a.ts")]),
      END([call("call-2", "read", { path: "src/a.ts" }), result("call-2", "read", true, "denied")]),
      END([errored("429 too many requests")], true),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events), exitOnEnd: false, timeoutMs: 4_000 });
    assert(
      names(r.toolUses).join() === "bash,read",
      `(b) a run that ends ON the retry still lists the calls it made (got ${JSON.stringify(names(r.toolUses))})`,
    );
    assert(
      rows(r) === "call-1,call-2",
      `(b) with the results the child did receive (got ${JSON.stringify(rows(r))})`,
    );
  }

  {
    // The same calls, answered in a segment that arrives AFTER the retry — the join
    // across the boundary, error included.
    const events = [
      END([call("call-1", "bash", { command: "ls" })], true),
      END([errored("429 too many requests")], true),
      END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", true, "denied")]),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events) });
    assert(
      names(r.toolUses).join() === "bash",
      `(b) the call of the FIRST segment is listed (got ${JSON.stringify(names(r.toolUses))})`,
    );
    assert(
      rows(r) === "call-1" && (r.toolResults ?? [])[0]?.isError === true,
      `(b) with the result it got in the LAST segment, error included (got ${JSON.stringify(r.toolResults)})`,
    );
  }

  // ── (d) the final text is the final segment's, never a superseded verdict line ──

  {
    const events = [
      END([said("VERDICT: APPROVED")], true),
      END([errored("429 too many requests")], true),
      END([said("VERDICT: ISSUES_FOUND — the gate is red")]),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events) });
    assert(
      r.text.includes("ISSUES_FOUND") && !r.text.includes("APPROVED"),
      `(d) a verdict line the retry superseded is not the result's text (got ${JSON.stringify(r.text)})`,
    );
  }

  // ── (e) a call pi re-emits in two segments is listed once ──────────────────────

  {
    const line = call("call-1", "bash", { command: "ls" });
    const events = [
      END([line], true),
      END([line], true),
      END([line, result("call-1", "bash", false, "a.ts"), said("Once.")]),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events) });
    assert(
      names(r.toolUses).join() === "bash",
      `(e) a call seen in three segments is listed once (got ${JSON.stringify(names(r.toolUses))})`,
    );
    assert(
      (r.toolResults ?? []).filter((x) => x.toolCallId === "call-1").length === 1,
      "(e) and its result appears once too",
    );
  }

  // ── (c) no retry: the change is invisible to the ordinary dispatch ─────────────

  {
    const messages = [
      call("call-1", "bash", { command: "ls" }),
      result("call-1", "bash", false, "a.ts"),
      said("Reading it now.", "toolUse"),
      call("call-2", "read", { path: "src/a.ts" }),
      result("call-2", "read", true, "no such file"),
      said("The file is small."),
    ];
    const { segments, lastAssistantMessageEnd } = pump([END(messages)]);
    const mine = collapse(segments, lastAssistantMessageEnd, "developer", 4200, 0, "");
    const alone = collapseEvents(END(messages), null, "developer", 4200, 0, "");
    assert(
      JSON.stringify(mine) === JSON.stringify(alone),
      "(c) a dispatch with no retry collapses exactly as the same events through collapseEvents alone",
    );
    // The golden captured from `origin/main` BEFORE the change, by running this arm
    // against the unmodified base. It is data under tmp/, not this run's own output:
    // a change to the single-segment shape has to be a change to the golden too.
    const goldenPath = process.env.PI_2782_GOLDEN;
    if (goldenPath === undefined || goldenPath === "") {
      assert(false, "(c) no golden named — run with PI_2782_GOLDEN=<tmp/issue-2782/golden.json>");
    } else {
      const golden = readFileSync(goldenPath, "utf8");
      assert(
        JSON.stringify(mine) === JSON.stringify(JSON.parse(golden)),
        `(c) and matches the golden captured from origin/main before the change (${JSON.stringify(mine).slice(0, 180)})`,
      );
    }
  }

  // ── (f) a call whose result never arrives keeps the existing shape ─────────────

  {
    // The call's own segment is a FINAL one (no `willRetry`), and its result never
    // comes: the child was ended before the tool answered.
    const { segments, lastAssistantMessageEnd } = pump([
      END([call("call-1", "bash", { command: "ls" }), said("Going to read.", "toolUse")]),
      END([errored("429 too many requests")], true),
      END([said("Answered.")]),
    ]);
    const r = collapse(segments, lastAssistantMessageEnd, "developer", 10, 0, "");
    assert(names(r.toolUses).join() === "bash", "(f) the unfinished call is listed");
    assert(
      r.toolResults === undefined,
      `(f) and NO result row is invented for it (got ${JSON.stringify(r.toolResults)})`,
    );
    const alone = collapseEvents(
      END([call("call-9", "bash", { command: "ls" })]),
      null,
      "developer",
      10,
      0,
      "",
    );
    assert(
      alone.toolResults === undefined && names(alone.toolUses).join() === "bash",
      "(f) which is exactly what the one-segment collapse leaves a resultless call as",
    );
  }

  // ── (g) the counts and the calls agree ─────────────────────────────────────────

  {
    const events = [
      END([call("call-1", "bash", { command: "ls" })], true),
      END([errored("429 too many requests")], true),
      END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "a.ts")]),
      END([said("Done.")]),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events) });
    const observed = emptyRunningState("developer");
    for (const event of events) ingestEvent(observed, event as never, 0);
    const turnsBefore = r.usage?.turns ?? 0;
    reconcileObservedCounts(r, observed);
    assert(
      (r.usage?.turns ?? 0) >= turnsBefore,
      `(g) the live count never revises the replay downward (${turnsBefore} → ${String(r.usage?.turns)})`,
    );
    assert(
      r.observedToolCalls === undefined || r.observedToolCalls >= r.toolUses.length,
      `(g) the live call count never contradicts what the result lists (${String(r.observedToolCalls)} vs ${String(r.toolUses.length)})`,
    );
    assert(
      names(r.toolUses).join() === "bash",
      `(g) with the pre-retry call listed (got ${JSON.stringify(names(r.toolUses))})`,
    );
  }
} finally {
  stage.dispose();
}

process.exit(exit);

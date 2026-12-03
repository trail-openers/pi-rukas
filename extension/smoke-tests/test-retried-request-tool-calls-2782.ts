#!/usr/bin/env bun
/**
 * #2782 — the calls a retried request made are the dispatch's calls.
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
 * spawn built. No pi binary, no model, no token spend. The segment shapes come from
 * `fixtures/segment-events-2782.ts`; the rows about an id reused by another call and
 * about a malformed event live in the sibling suite
 * `test-retried-request-call-identity-2782.ts`.
 *
 * The rules this file pins (the issue's decisions):
 *   (a) a call made before a retry is listed, together with the calls after it;
 *   (b) so is a call whose result only ever appeared in a LATER segment — the case the
 *       issue measured as `toolUses` empty with `ok` true;
 *   (c) a dispatch with no retry collapses exactly as the same events through
 *       `collapseEvents` alone, and matches the golden captured from `origin/main`
 *       before the change — compared as a canonical form, so no key-order accident of
 *       `JSON.stringify` decides the row;
 *   (d) `text` stays the FINAL segment's text — a verdict line a retry superseded
 *       never becomes the answer;
 *   (e) a call pi re-emits in two consecutive segments' message lists is listed once,
 *       and a call Pi stamped no id for is not merged with its own re-emission;
 *   (f) a call whose result never arrived is a listed call with no result row — the
 *       shape the collapse already gives a resultless call, not a new one — and a
 *       result whose call was never listed is dropped with it;
 *   (g) the counts stay the live path's: `reconcileObservedCounts` agrees with what the
 *       result lists.
 *
 * The retention budget and its truncation mark are the sibling suite
 * `test-retried-request-retention-2782.ts`; the call identity rules and the malformed
 * events are `test-retried-request-call-identity-2782.ts`.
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
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { emptyRunningState, ingestEvent } from "../src/progress.ts";
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { collapseDispatch, createDispatchSegments } from "../src/spawn-segments.ts";
import { reconcileObservedCounts } from "../src/spawn-support.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import {
  END,
  call,
  callNoId,
  canonical,
  describeCalls,
  errored,
  linesOf,
  names,
  result,
  rows,
  said,
} from "./fixtures/segment-events-2782.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { type StubConfig, createRpcStubStage } from "./lib/rpc-eof-stub.ts";

// The child is the rpc stub, never a Pi process, but the dispatch reaches the real
// `child_process.spawn` seam the offline suite forbids by default. Restored in the
// `finally` below, so a file that runs after this one in the same process is not
// left with live spawns switched on.
const PRIOR_ALLOW_LIVE_SPAWN = process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN;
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

/**
 * The pump, driven the way `spawn.ts` drives it: every `agent_end` reaches the
 * accumulator in arrival order and the last assistant `message_end` the fallback slot.
 * For the rows that judge the collapse alone, with no process involved.
 */
function pump(events: readonly unknown[]): {
  segments: ReturnType<typeof createDispatchSegments>;
  lastAssistantMessageEnd: PiJsonEvent | null;
} {
  const segments = createDispatchSegments();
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
      END(
        [call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "a.ts")],
        true,
      ),
      END([call("call-2", "read", { path: "src/a.ts" }), result("call-2", "read", false, "code")]),
      END([said("All green.")]),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events), printOnPrompt: true });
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
    assert(
      r.toolUsesTruncated === undefined,
      `(a) a dispatch of five segments carries no truncation bit at all (got ${String(r.toolUsesTruncated)})`,
    );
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
    const r = await dispatch({
      stdoutLines: linesOf(events),
      printOnPrompt: true,
      exitOnEnd: false,
      timeoutMs: 4_000,
    });
    assert(
      names(r.toolUses).join() === "bash,read",
      `(b) a run that ends ON the retry still lists the calls it made (got ${JSON.stringify(names(r.toolUses))})`,
    );
    assert(
      rows(r) === "call-1,call-2",
      `(b) with the results the child did receive (got ${JSON.stringify(rows(r))})`,
    );
    // The stub exits on stdin end here, so this is the ordinary outcome of a run
    // whose last line was a retrying `agent_end`: the calls survive from the segments
    // pi replayed, and nothing about the process is a kill. What the row pins is the
    // calls, and that the result is not silently an empty one.
    assert(
      r.exitCode === 0 && r.ok === true,
      `(b) and the child that ended there exits cleanly rather than faking a kill (ok=${String(r.ok)}, exitCode=${String(r.exitCode)}, killCause=${String(r.killCause)})`,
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
    const r = await dispatch({ stdoutLines: linesOf(events), printOnPrompt: true });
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
    const r = await dispatch({ stdoutLines: linesOf(events), printOnPrompt: true });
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
    const r = await dispatch({ stdoutLines: linesOf(events), printOnPrompt: true });
    assert(
      names(r.toolUses).join() === "bash",
      `(e) a call seen in three segments is listed once (got ${JSON.stringify(names(r.toolUses))})`,
    );
    assert(
      (r.toolResults ?? []).filter((x) => x.toolCallId === "call-1").length === 1,
      "(e) and its result appears once too",
    );
  }

  {
    // (e), the arm that pins the explicit identical-replay rule rather than the
    // incidental one: an id-LESS call cannot be identified by id, so the only thing
    // that could merge the two copies is a content rule. Deleting the fold's identity
    // check leaves both copies of every replay listed and fails here.
    const { segments } = pump([
      END([callNoId("bash", { command: "ls" })], true),
      END([callNoId("bash", { command: "ls" })], true),
      END([callNoId("bash", { command: "ls" })]),
    ]);
    assert(
      segments.calls().toolUses.length === 3,
      `(e) an id-less call is unidentifiable, so each copy rides as itself and none merges (got ${String(segments.calls().toolUses.length)})`,
    );
    const replayed = call("call-1", "bash", { command: "ls" });
    const merged = pump([END([replayed], true), END([replayed], true), END([replayed])]);
    assert(
      merged.segments.calls().toolUses.length === 1,
      `(e) and the same call WITH its id, re-emitted byte-identically, is one entry (got ${String(merged.segments.calls().toolUses.length)})`,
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
    const mine = collapseDispatch(segments, lastAssistantMessageEnd, "developer", 4200, 0, "");
    const alone = collapseEvents(END(messages), null, "developer", 4200, 0, "");
    assert(
      canonical(mine) === canonical(alone),
      "(c) a dispatch with no retry collapses exactly as the same events through collapseEvents alone",
    );
    // The golden is committed data, not this run's own output: it holds the bytes the
    // unmodified `origin/main` produced for these events, captured by running this arm
    // against the base before the change. A change to the single-segment shape has to
    // be a change to the golden too, and a missing fixture is a failure, not a skip.
    const golden = readFileSync(
      `${import.meta.dirname}/fixtures/spawn-segments/golden-2782-single-segment.json`,
      "utf8",
    );
    assert(
      canonical(mine) === canonical(JSON.parse(golden)),
      `(c) and matches the golden captured from origin/main before the change (${canonical(mine).slice(0, 180)})`,
    );
    assert(
      Object.prototype.hasOwnProperty.call(mine, "toolUsesTruncated") === false,
      "(c) and the single-segment result carries no truncation key at all",
    );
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
    const r = collapseDispatch(segments, lastAssistantMessageEnd, "developer", 10, 0, "");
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

  {
    // (f2) an ORPHAN row is dropped: a result for a call the fold never listed must
    // not survive as a row, or `toolResults` stops being the subset of `toolUses` the
    // contract says (`types.ts`) and a reader credits a call that never ran. The
    // realistic shape is Pi replaying a tool result whose assistant call the retry
    // dropped from every segment, which is also the arm the error/aborted rule reaches:
    // a call whose turn came back `error` ran nothing, and the result naming it does
    // not turn it into work.
    const { segments } = pump([
      END([errored("429 too many requests")], true),
      END([result("ghost-1", "bash", false, "ran anyway"), said("Answered.")]),
    ]);
    const set = segments.calls();
    assert(
      set.toolUses.length === 0,
      `(f2) the call the error turn named is not listed (got ${describeCalls(set.toolUses)})`,
    );
    assert(
      set.toolResults.length === 0,
      `(f2) and the result naming it is dropped with it, so rows never outnumber calls (got ${JSON.stringify(set.toolResults)})`,
    );
  }

  {
    // (f3) the other orphan shape: a result whose call was never listed at all —
    // pi's replay carried the result and dropped the assistant turn that made it.
    const { segments } = pump([
      END([errored("429 too many requests")], true),
      END([result("ghost-2", "read", false, "contents"), said("Answered.")]),
    ]);
    const set = segments.calls();
    assert(
      set.toolUses.length === 0 && set.toolResults.length === 0,
      `(f3) a result with no listed call leaves neither list with an entry the other cannot join to (calls=${String(set.toolUses.length)}, rows=${String(set.toolResults.length)})`,
    );
  }

  // ── (g) the counts and the calls agree ─────────────────────────────────────────

  {
    // What this row FED, stated independently of anything the result reports back.
    // The two paths count two different things and both are pinned here:
    //   - the replay's `turns` is the assistant messages of the FINAL segment
    //     (`collapseEvents` reads one segment), which is the one `said` turn;
    //   - the live path counts `message_end` events, which this fixture does not
    //     emit — so it is 0, and `reconcileObservedCounts` must leave the replay's
    //     figure alone rather than overwrite it with the live zero.
    const FED_FINAL_SEGMENT_TURNS = 1;
    const FED_MESSAGE_ENDS = 0;
    const FED_CALLS = 1;
    const events = [
      END([call("call-1", "bash", { command: "ls" })], true),
      END([errored("429 too many requests")], true),
      END([call("call-1", "bash", { command: "ls" }), result("call-1", "bash", false, "a.ts")]),
      END([said("Done.")]),
    ];
    const r = await dispatch({ stdoutLines: linesOf(events), printOnPrompt: true });
    const observed = emptyRunningState("developer");
    for (const event of events) {
      ingestEvent(observed, event as Parameters<typeof ingestEvent>[1], 0);
    }
    const turnsBefore = r.usage?.turns ?? 0;
    reconcileObservedCounts(r, observed);
    assert(
      (r.usage?.turns ?? 0) >= turnsBefore,
      `(g) the live count never revises the replay downward (${turnsBefore} → ${String(r.usage?.turns)})`,
    );
    assert(
      turnsBefore === FED_FINAL_SEGMENT_TURNS,
      `(g) the replay counted the ${String(FED_FINAL_SEGMENT_TURNS)} assistant turn of the final segment it read (got ${String(turnsBefore)})`,
    );
    assert(
      (r.usage?.turns ?? 0) === FED_FINAL_SEGMENT_TURNS && observed.turns === FED_MESSAGE_ENDS,
      `(g) and a live path that saw ${String(FED_MESSAGE_ENDS)} message_end left the replay's figure standing (live ${String(observed.turns)}, result ${String(r.usage?.turns)})`,
    );
    assert(
      r.observedToolCalls === undefined || r.observedToolCalls >= r.toolUses.length,
      `(g) the live call count never contradicts the ${String(FED_CALLS)} call the result lists (${String(r.observedToolCalls)} vs ${String(r.toolUses.length)})`,
    );
    assert(
      r.toolUses.length === FED_CALLS,
      `(g) and the replay lists the same ${String(FED_CALLS)} call — the pre-retry one (got ${describeCalls(r.toolUses)})`,
    );
  }
} finally {
  stage.dispose();
  if (PRIOR_ALLOW_LIVE_SPAWN === undefined) {
    Reflect.deleteProperty(process.env, "PI_ENSEMBLE_ALLOW_LIVE_SPAWN");
  } else {
    process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = PRIOR_ALLOW_LIVE_SPAWN;
  }
}

process.exit(exit);

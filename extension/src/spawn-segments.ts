/**
 * spawn-segments — the tool calls of a whole dispatch, not just its last segment.
 *
 * A child that retries a request inside one dispatch — a 429 that pi retries itself
 * (`runAgentLoopContinue`), or a compaction after an overflow or an output-limit
 * stop — emits ONE `agent_end` per segment, and each carries only the messages
 * produced since the previous one. `spawn.ts` keeps the last of them (that is what
 * bounds per-spawn memory), so the last segment alone is all `collapseEvents`
 * reads: a tool call made before the retry is absent from `DispatchResult.toolUses`
 * and the text said before it is gone. The counts have long had this correction
 * (`spawn-support.ts`'s `reconcileObservedCounts`, which reads the live
 * `runningState`); this module is the same correction for the calls themselves.
 *
 * What it owns:
 *
 *   - **the call set.** Every `agent_end` of the dispatch is folded in here, so
 *     the answer does not depend on which segment survived. Re-folding a repeated
 *     event is a no-op, and folding a segment out of order lands in the same array.
 *     `toolUses` lists every call of the dispatch in first-seen order,
 *     de-duplicated by id: pi's retry re-emits an assistant message it already
 *     emitted, and a call the child made once must read as one call. A call whose
 *     id pi did not stamp cannot be identified, so it rides as itself rather than
 *     being merged with an unrelated id-less call.
 *   - **the join, in the shape the single-segment path already builds.** A call is
 *     paired with its result by id — `isError`, the bounded result text, and
 *     `report_workstream`'s structured echo — by `collapseEvents` itself, so the
 *     rows of a joined run and of one segment cannot drift apart (#1652). A call
 *     whose result never arrived, because the retry or the kill came first, stays a
 *     listed call with no result entry, which is what a resultless call reads as
 *     now: nothing is invented for it, so `observedToolCalls`, the lens evidence
 *     readers and the lean extractors all match one shape.
 *   - **not the text.** `DispatchResult.text` stays the FINAL segment's text, so a
 *     reader that judges a verdict out of it (the lens retry loop, the adversarial
 *     gate) never starts reading a line the retry superseded as the child's answer.
 *     The calls cover the whole dispatch; the answer is the last thing the child
 *     said.
 *   - **not the counts.** `turns`, usage and `observedToolCalls` come from what the
 *     pump watched go past, live, and `reconcileObservedCounts` keeps that seam.
 *
 * A child whose last event is a retrying `agent_end` — pi was about to retry and
 * the run ended before the retry answered (a kill, or the child exiting) — keeps
 * today's answer: no replay, so the collapse falls back to the last assistant
 * `message_end` and the stderr text or `(no output)`. Reading a segment that was
 * about to be replayed as the child's reply would be a guess about work that did
 * not finish.
 */

import type { PiContentBlock, PiJsonEvent, PiMessage } from "./pi-event-shapes.ts";
import { collapseEvents } from "./spawn-collapse-events.ts";
import type { DispatchResult } from "./types.ts";

/** One tool result as `DispatchResult.toolResults` carries it (`types.ts`). */
export type DispatchToolResult = NonNullable<DispatchResult["toolResults"]>[number];

/** What one dispatch's segments add up to: every call of the run, each listed
 * once, each joined to the result the child received for it. */
export interface DispatchCallSet {
  toolUses: PiContentBlock[];
  toolResults: DispatchToolResult[];
}

/** The per-spawn accumulator of `collapseEvents`' inputs — the one shape
 * `spawn.ts` holds for the collapse, so its pump hands it every `agent_end`. */
export interface DispatchSegments {
  /** Fold one parsed `agent_end` into the dispatch and hand it back, so the spawn's
   * own last-segment slot and this accumulator have one writer for the same line and
   * can never disagree about which segments the dispatch saw. Idempotent per event. */
  observe: (event: PiJsonEvent) => PiJsonEvent;
  /** The last `agent_end` pi emitted that was not a retry boundary — the source
   * of the final text, the stop reason and the usage the collapse reads. */
  finalAgentEnd: () => PiJsonEvent | null;
  /** The calls of the whole dispatch, joined as `collapseEvents` shapes them. */
  calls: () => DispatchCallSet;
  /** How many `agent_end` events were folded in; 0 means no replay at all. */
  observed: () => number;
}

/**
 * The collapse of one whole dispatch: `collapseEvents` over the final segment, with
 * `toolUses` and `toolResults` replaced by the accumulated calls of EVERY segment.
 *
 * The text, the usage, the stop reason and every kill attribution stay exactly what
 * the final segment produced — this changes which calls the result lists, and
 * nothing a verdict reader reads. With no `agent_end` at all (the child died before
 * answering anything) the accumulator has nothing to add, and the result is what
 * `collapseEvents` builds alone: the last assistant `message_end`, or no replay.
 */
export function collapseDispatch(
  segments: DispatchSegments,
  lastAssistantMessageEnd: PiJsonEvent | null,
  role: string,
  ms: number,
  exitCode: number | null,
  stderr: string,
): DispatchResult {
  const result = collapseEvents(
    segments.finalAgentEnd(),
    lastAssistantMessageEnd,
    role,
    ms,
    exitCode,
    stderr,
  );
  if (segments.observed() === 0) return result;
  const { toolUses, toolResults } = segments.calls();
  result.toolUses = toolUses;
  // Absent means the replay carried no result message at all, which is a
  // distinguishable answer from an empty list (`types.ts`), so it is written only
  // when the dispatch actually recorded results.
  if (toolResults.length > 0) result.toolResults = toolResults;
  return result;
}

/**
 * Accumulates a dispatch's `agent_end` segments into the inputs of one collapse.
 * One instance per spawn, owned by `spawn.ts` and fed from its stdout pump; it
 * dies with the child, so a segment cannot leak across dispatches.
 */
export function createDispatchSegments(): DispatchSegments {
  /** id → the call as pi first recorded it; insertion order is the child's order. */
  const calls = new Map<string, PiContentBlock>();
  /** The calls pi recorded without an id: unidentifiable, so none is merged away. */
  const idless: PiContentBlock[] = [];
  /** Every segment folded so far, in arrival order — the join reads them all. */
  const seen: PiJsonEvent[] = [];
  let final: PiJsonEvent | null = null;

  return {
    observe(event: PiJsonEvent): PiJsonEvent {
      seen.push(event);
      for (const msg of event.messages ?? []) {
        if (msg.role !== "assistant") continue;
        // An `error` / `aborted` turn ran none of the calls its blocks name — the
        // agent loop returns before the tool batch — so its blocks are not calls the
        // child made. Same rule `spanEdges` applies to the in-flight set.
        if (msg.stopReason === "error" || msg.stopReason === "aborted") continue;
        for (const block of msg.content ?? []) {
          if (block.type !== "toolCall") continue;
          if (typeof block.id === "string" && block.id !== "") {
            if (!calls.has(block.id)) calls.set(block.id, block);
          } else {
            idless.push(block);
          }
        }
      }
      if (event.willRetry !== true) final = event;
      return event;
    },
    finalAgentEnd: () => final,
    /** How many `agent_end` events were folded in. A dispatch with none has no
     * replay to correct, and the collapse keeps its fallback answer. */
    observed: () => seen.length,
    calls: (): DispatchCallSet => {
      // The whole dispatch through the one shaper there is — as one segment, so
      // `collapseEvents` keeps owning `isError`, the bounded result text, the
      // `report_workstream` echo and the nested (`codemode`) rows, and a joined
      // run cannot drift from the rows a single segment produces. The replay path
      // is chosen by passing no `message_end` fallback, and `turns`/usage are not
      // read off this result: the counts stay the live path's, which is
      // `reconcileObservedCounts`'s seam.
      const messages: PiMessage[] = [];
      for (const event of seen) messages.push(...(event.messages ?? []));
      // `role` is a display label on the result and reaches no row; `ms` /
      // `exitCode` are likewise unread here — the caller's result carries them.
      const joined =
        messages.length === 0
          ? { toolUses: [] as PiContentBlock[], toolResults: [] as DispatchToolResult[] }
          : collapseEvents({ type: "agent_end", messages }, null, "spawn", 0, 0, "");
      const byId = new Map((joined.toolResults ?? []).map((r) => [r.toolCallId, r]));
      const toolUses: PiContentBlock[] = [...calls.values(), ...idless];
      // A call whose result never arrived — the retry or the kill came first —
      // contributes no row, as a resultless call contributes none today.
      const rows = toolUses
        .map((b) => (typeof b.id === "string" ? byId.get(b.id) : undefined))
        .filter((r): r is DispatchToolResult => r !== undefined);
      // A result whose call pi cut from every replay still belongs to the dispatch,
      // so it lands after the calls that could be joined to it rather than with the
      // call it names.
      const joinedIds = new Set(rows.map((r) => r.toolCallId));
      const orphans = (joined.toolResults ?? []).filter((r) => !joinedIds.has(r.toolCallId));
      return { toolUses, toolResults: [...rows, ...orphans] };
    },
  };
}

/**
 * One dispatch's done-detection: the one-way flag, the `completePrompt` that
 * ends stdin on the first `agent_end`, and the two read seams that report it.
 *
 * In `--mode rpc` the child stays alive after the prompt's `agent_end` waiting
 * for more commands, so the fire-and-forget contract closes stdin on the first
 * one and Pi exits cleanly. The flag guards the double-trigger for a child that
 * emits `agent_end` more than once. Moved out of `spawn.ts` for the §12 size
 * cap; `onReported` is a parameter because the bound's reap is armed there.
 */
export function createPromptCompletion(opts: {
  /** Ends the child's stdin; may throw once the child is already gone. */
  endStdin: () => void;
  /** Runs on the first completion, whatever else happens (#1521 reaps a bound). */
  onReported: () => void;
}): {
  complete: () => void;
  reported: () => boolean;
} {
  let completed = false;
  return {
    complete: () => {
      if (completed) return;
      completed = true;
      opts.onReported();
      try {
        opts.endStdin();
      } catch {
        /* child already gone */
      }
    },
    reported: () => completed,
  };
}

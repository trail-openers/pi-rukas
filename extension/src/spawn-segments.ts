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
 *     the answer does not depend on which segment survived — and it is folded in
 *     as it arrives, never kept as raw segments to be re-read at the end. Re-
 *     folding a repeated event is a no-op, and folding a segment out of order
 *     lands in the same array.
 *
 *     `toolUses` lists every call of the dispatch in first-seen order. Calls are
 *     identified by content, not by id alone, because **providers restart tool-call
 *     ids per request**: the `call_1` of the segment before a retry and the
 *     `call_1` of the segment after it are usually two different tools. So a call
 *     whose id, name and serialised `arguments` all match a call already listed is
 *     the same call re-emitted by pi's retry and is listed once; the same id with a
 *     different name or different arguments is a DISTINCT call and is listed as an
 *     additional entry, in order. A call whose id pi did not stamp cannot be
 *     identified at all, so it rides as itself rather than being merged with an
 *     unrelated id-less call.
 *
 *     A call is kept at most `SEGMENT_MAX_CALLS` times and the folded calls and
 *     results carry at most `SEGMENT_MAX_BYTES` of serialised arguments. Past
 *     either the fold stops adding and says so once in the trace and once on the
 *     result (`toolUsesTruncated`): what was collected stays, nothing is evicted
 *     silently, because a call quietly dropped from an evidence list is the
 *     silence the whole module exists to remove.
 *   - **the join, in the shape the single-segment path already builds.** A call is
 *     paired with its result — `isError`, the bounded result text, and
 *     `report_workstream`'s structured echo — by `collapseEvents` itself, so the
 *     rows of a joined run and of one segment cannot drift apart (#1652). The join
 *     rule: a result row belongs to the call of the SAME id AND the SAME tool name,
 *     and where two kept calls share both, to the MOST RECENTLY listed of those that
 *     have no row of their own — a fresh request reuses the id and the name of a call
 *     still waiting for its answer, and the row the child just received is that new
 *     call's. Two results for two such calls land one on each, in the order the child
 *     received them. A call whose result never arrived, because the retry or the kill
 *     came first, stays a listed call with no result entry, which is what a
 *     resultless call reads as now: nothing is invented for it, so
 *     `observedToolCalls`, the lens evidence readers and the lean extractors all
 *     match one shape. A result whose call was never listed — because its turn was an
 *     `error` / `aborted` stop that ran nothing, or because the retention budget
 *     stopped the fold before the call was kept — is DROPPED: `toolResults` is a
 *     subset of what `toolUses` lists, so no reader joins a row to a call it cannot
 *     see.
 *   - **the verdict text and salvage text are separate.** `DispatchResult.text`
 *     stays the FINAL segment's text, so a reader that judges a verdict out of it
 *     never starts reading a line the retry superseded as the child's answer. A
 *     reviewer seat additionally retains `salvageText` from every assistant turn
 *     for bound-end evidence; ordinary children do not pay that memory cost.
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

import { createHash } from "node:crypto";
import { proofSalvageLines, proofSalvageText } from "./lean-direct-proof-review-normalise.ts";
import type { PiContentBlock, PiJsonEvent, PiMessage } from "./pi-event-shapes.ts";
import {
  TOOL_RESULT_DETAILS_MAX,
  boundedResultText,
  carriedDetails,
  collapseEvents,
  creditNestedReporterCalls,
} from "./spawn-collapse-events.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchResult } from "./types.ts";

/**
 * The most calls the accumulator keeps for one dispatch, and the most serialised
 * argument text it keeps, in characters. Both are retention budgets on the ONE
 * per-spawn accumulator that a child's own tool calls can fill: the largest real
 * dispatch measured in this repo's run archive recorded 997 calls and ~1 MB of
 * serialised arguments, so the call ceiling sits 30x and the byte ceiling 32x above
 * what an honest child reaches, while staying under the ~64 MiB of retained
 * argument text a spawn may hold. A stream that reaches either is pathological, and
 * the fold then stops adding rather than growing: what was collected is kept, and
 * the result says so (`toolUsesTruncated`) instead of quietly losing calls.
 */
export const SEGMENT_MAX_CALLS = 30_000;
export const SEGMENT_MAX_BYTES = 32 * 1024 * 1024;

/**
 * The identity of one call: id, tool name and serialised arguments, in a JSON array
 * so no field's content can be read as another's separator. Providers restart
 * tool-call ids per request, so the id alone names two DIFFERENT calls across a
 * retry boundary; all three matching is what makes a call pi re-emitted the same call.
 */
function callIdentity(id: string, name: string, argsJson: string): string {
  return JSON.stringify([id, name, argsJson]);
}

/**
 * One call's arguments, sized for the retention budget and serialised for the
 * identity, in one pass over the value. `json` is absent when JSON cannot express
 * the arguments, which makes the call unidentifiable and routes it in among the
 * id-less calls; `bytes` is what the fold charges for keeping it — the character
 * length of the serialisation, or the size Pi reports (`argumentsBytes`) when it
 * dropped the value for size and left the child's call otherwise intact. Neither the
 * string nor the size rides on the entry: the block stays the child's own object, as
 * it does in the single-segment path.
 */
function argumentSize(args: unknown, reportedBytes: unknown): { json?: string; bytes: number } {
  const reported = typeof reportedBytes === "number" && reportedBytes > 0 ? reportedBytes : 0;
  if (args === undefined) return { bytes: reported };
  try {
    const json = JSON.stringify(args) as string;
    return { json, bytes: Math.max(json.length, reported) };
  } catch {
    return { bytes: reported };
  }
}

/** What one tool-result row adds to the retention budget: the text it keeps and the
 * echo it keeps. `details` is charged at its own cap rather than at the length of
 * one value nobody built yet, so a stream of echoes cannot reach the byte ceiling
 * through the one channel whose size the accumulator does not control. */
function resultRowBytes(text: string, details: unknown): number {
  return text.length + (details === undefined ? 0 : TOOL_RESULT_DETAILS_MAX);
}

/**
 * The nested (`codemode`) reporter calls of one segment, in the shape
 * `collapseEvents` gives them. The accumulator keeps no raw segments, so this is the
 * one place it re-reads an event — and it is bounded to the final segment, the same
 * one the collapse of the result already reads.
 */
/**
 * The nested (`codemode`) reporter calls of one segment, in the shape
 * `collapseEvents` gives them, in message order. The accumulator keeps no raw
 * segments, so this is the one place it re-reads an event — and it reads only the
 * final segment, the same one the collapse of the result already reads.
 */
function collapseNestedToolUses(segment: PiJsonEvent, role: string): PiContentBlock[] {
  const messages = Array.isArray(segment.messages) ? segment.messages : [];
  const nested: PiContentBlock[] = [];
  for (const msg of messages) {
    if (!msg || msg.role !== "toolResult") continue;
    creditNestedReporterCalls(msg, role, nested);
  }
  return nested;
}

/** One tool result as `DispatchResult.toolResults` carries it (`types.ts`). */
export type DispatchToolResult = NonNullable<DispatchResult["toolResults"]>[number];

/** What one dispatch's segments add up to: every call of the run, each listed
 * once, each joined to the result the child received for it. */
export interface DispatchCallSet {
  toolUses: PiContentBlock[];
  toolResults: DispatchToolResult[];
  /** True only when a retention budget stopped the fold. `collapseDispatch` puts it
   * on the result as `toolUsesTruncated`, and its absence means nothing was lost. */
  truncated: boolean;
}

/** The per-spawn accumulator of `collapseEvents`' inputs — the one shape
 * `spawn.ts` holds for the collapse, so its pump hands it every `agent_end`. */
export interface DispatchSegments {
  /** Fold one parsed assistant `message_end` or `agent_end` into the dispatch. Idempotent
   * per event: pi re-emits an assistant turn on a retry, and the fold recognises it as
   * the same call. Never throws — a malformed line is an event with nothing in it, not
   * a failed dispatch, and the pump that calls it traces and continues. */
  observe: (event: PiJsonEvent) => void;
  /** The last `agent_end` pi emitted that was not a retry boundary — the source
   * of the final text, the stop reason and the usage the collapse reads. */
  finalAgentEnd: () => PiJsonEvent | null;
  /** The calls of the whole dispatch, joined as `collapseEvents` shapes them. */
  calls: () => DispatchCallSet;
  /** How many `agent_end` events were folded in; 0 means no replay at all. */
  observed: () => number;
  /** Finding-bearing assistant text retained for reviewer-seat bound-end salvage. */
  salvageText?: () => string;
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
  const salvageText = segments.salvageText?.() ?? "";
  if (salvageText !== "") result.salvageText = salvageText;
  if (segments.observed() === 0) return result;
  const { toolUses, toolResults, truncated } = segments.calls();
  result.toolUses = toolUses;
  // Absent means the replay carried no result message at all, which is a
  // distinguishable answer from an empty list (`types.ts`), so it is written only
  // when the dispatch actually recorded results.
  if (toolResults.length > 0) result.toolResults = toolResults;
  // The same rule for the truncation bit: the key rides only when a budget really
  // stopped the fold, so an ordinary dispatch's result keeps the exact shape it had.
  if (truncated) result.toolUsesTruncated = true;
  return result;
}

/**
 * Accumulates a dispatch's assistant turns and `agent_end` segments into the inputs of one collapse.
 * One instance per spawn, owned by `spawn.ts` and fed from its stdout pump; it
 * dies with the child, so a segment cannot leak across dispatches.
 *
 * Each segment is folded **as it arrives** and then dropped: what is retained is the
 * call list, the rows joined to those calls, and the final non-retrying segment —
 * never the raw segments. Keeping the raw events re-reads and re-shapes the whole
 * dispatch at every retry boundary, which is quadratic in the child's stream and
 * retains the child's entire argument text for a result whose job is to list calls.
 */
export function createDispatchSegments(retainAssistantText = false): DispatchSegments {
  /** The listed calls, in first-seen order. A call pi re-emits is not listed twice. */
  const kept: PiContentBlock[] = [];
  /** `callIdentity` → the index in `kept` of the call carrying that identity. */
  const listed = new Map<string, number>();
  /** Row per listed call, index-aligned with `kept`; `undefined` while its result is unknown. */
  const rows: (DispatchToolResult | undefined)[] = [];
  /** How much argument text and result text the fold has taken; the budget's counter. */
  let retainedBytes = 0;
  /** One trace line per dispatch, whatever the fold does after it. */
  let traced = false;
  let truncated = false;
  let final: PiJsonEvent | null = null;
  let count = 0;
  const assistantParts: string[] = [];
  const assistantMessages = new Set<string>();
  let lastSalvageLine = "";

  /** Retain only finding-bearing text across turns and retry replays. Hashing the text keeps
   *  replay deduplication bounded; unrelated prose is discarded as it arrives. */
  const retainMessages = (messages: readonly PiMessage[]): void => {
    if (!retainAssistantText) return;
    for (const msg of messages) {
      if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
      const hash = createHash("sha256");
      for (const block of msg.content)
        if (block.type === "text" && typeof block.text === "string") {
          hash.update(block.text);
          hash.update("\0");
        }
      const identity = hash.digest("hex");
      if (assistantMessages.has(identity)) continue;
      assistantMessages.add(identity);
      for (const block of msg.content) {
        if (block.type !== "text" || typeof block.text !== "string") continue;
        const lines = proofSalvageLines(block.text);
        if (lines.length > 0) assistantParts.push(...lines);
        else {
          const fallback = proofSalvageText(block.text);
          if (fallback !== "") lastSalvageLine = fallback;
        }
      }
    }
  };

  /** The one place a retention budget is decided: keep what fits, stop at a cap,
   * never evict, and say so once. */
  function fits(bytes: number): boolean {
    if (kept.length < SEGMENT_MAX_CALLS && retainedBytes + bytes <= SEGMENT_MAX_BYTES) {
      retainedBytes += bytes;
      return true;
    }
    if (!traced) {
      traced = true;
      truncated = true;
      traceWarn(
        `spawn: segment accumulator reached its retention budget at ${String(kept.length)} call(s); result marked toolUsesTruncated`,
      );
    }
    return false;
  }

  /** Join one result message to the call it names — same id AND same tool name — or
   * drop it when it names no listed call. Searched from the MOST RECENT call back:
   * when a provider's fresh request reuses both the id and the tool name of a call
   * still waiting for its result, the row belongs to the call this segment just
   * added, not to the earlier one that has been waiting across the retry. Two
   * results for two such calls therefore land one on each, in the order the child
   * received them. */
  function joinResult(msg: PiMessage): void {
    if (typeof msg.toolCallId !== "string") return;
    const toolName = msg.toolName ?? "";
    const text = boundedResultText(msg.content ?? []);
    const details = carriedDetails(toolName, msg.details);
    let at = -1;
    for (let i = kept.length - 1; i >= 0; i--) {
      const b = kept[i];
      if (
        rows[i] === undefined &&
        b !== undefined &&
        b.id === msg.toolCallId &&
        (b.name ?? "") === toolName
      ) {
        at = i;
        break;
      }
    }
    // A result whose call is not listed is not evidence about a call the reader can
    // see, and `toolResults` is a subset of `toolUses` by contract (`types.ts`): the
    // row is dropped, not filed next to a call it does not belong to.
    if (at < 0 || !fits(resultRowBytes(text, details))) return;
    rows[at] = {
      toolCallId: msg.toolCallId,
      toolName,
      // Fail closed, as the one-segment collapse does: only an explicit `false` is a success.
      isError: msg.isError !== false,
      text,
      ...(details === undefined ? {} : { details }),
    };
  }

  return {
    observe(event: PiJsonEvent): void {
      if (!event || typeof event !== "object") return;
      if (event.type === "message_end") {
        retainMessages(event.message === undefined ? [] : [event.message]);
        return;
      }
      if (event.type !== "agent_end") return;
      const messages = Array.isArray(event.messages) ? event.messages : [];
      retainMessages(messages);
      count += 1;
      // A malformed `agent_end` — a Pi older or newer than the shape this file knows —
      // is an event with nothing in it. Nothing here may throw: the fold is an
      // observer of a live child's stream, not a gate on it.
      /** This segment's results, joined after the calls: a call and its result in one
       * segment are matched in-segment, and a result for a call of an EARLIER segment
       * is matched then too, so re-seeing one finds the call still unmatched. */
      const results: PiMessage[] = [];
      for (const msg of messages) {
        if (!msg || typeof msg !== "object") continue;
        if (msg.role === "toolResult") {
          results.push(msg);
          continue;
        }
        if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
        // An `error` / `aborted` turn ran none of the calls its blocks name — the
        // agent loop returns before the tool batch — so its blocks are not calls the
        // child made. Same rule `spanEdges` applies to the in-flight set.
        if (msg.stopReason === "error" || msg.stopReason === "aborted") continue;
        for (const block of msg.content) {
          if (!block || block.type !== "toolCall") continue;
          // Sized once for the retention budget; the serialisation is computed once for
          // the identity and kept on neither the entry nor the budget.
          const size = argumentSize(block.arguments, block.argumentsBytes); // A call pi gave no id, or arguments JSON cannot express, cannot be
          // identified, so it rides as itself rather than merging with an unrelated
          // id-less call. It still costs the budget: this is a channel a pathological
          // stream can fill, and an unbounded one would defeat the cap it sits under.
          if (typeof block.id !== "string" || block.id === "" || typeof size.json !== "string") {
            if (fits(size.bytes)) {
              kept.push(block);
              rows.push(undefined);
            }
            continue;
          }
          const identity = callIdentity(block.id, block.name ?? "", size.json as string);
          if (listed.has(identity)) continue; // pi re-emitted this call: one entry.
          if (!fits(size.bytes)) continue;
          listed.set(identity, kept.length);
          kept.push(block);
          rows.push(undefined);
        }
      }
      for (const msg of results) joinResult(msg);
      if (event?.willRetry !== true) final = event;
    },
    finalAgentEnd: () => final,
    /** How many `agent_end` events were folded in. A dispatch with none has no
     * replay to correct, and the collapse keeps its fallback answer. */
    observed: () => count,
    salvageText: () => (assistantParts.length > 0 ? assistantParts.join("\n") : lastSalvageLine),
    calls: (): DispatchCallSet => {
      // The nested (`codemode`) reporter rows: Pi records them on the parent's
      // `toolResult` message and not as an assistant block, so the fold above cannot
      // see them and `collapseEvents` is the one place that credits them. They are
      // read off the final segment — the one event this accumulator keeps whole —
      // which is exactly the arm the single-segment collapse uses, so a joined run
      // cannot disagree with a one-segment run about a nested call. The fold already
      // shapes every other row the way `collapseEvents` does (#1652), so nothing else
      // needs this pass and it reads one segment, not the stream.
      const nested = final === null ? [] : collapseNestedToolUses(final, "spawn");
      return {
        toolUses: [...kept, ...nested],
        // A row exists only where a listed call was named, so the rows are a subset of
        // `toolUses` by construction and in the calls' own order.
        toolResults: rows.filter((r): r is DispatchToolResult => r !== undefined),
        truncated,
      };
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

/**
 * dispatch_steer — PM-callable mid-flight course correction for a running
 * subagent (#153).
 *
 * Use case: PM observes (typically via dispatch_peek) that a child is going
 * off-rails — rabbit hole, scope drift, time-box about to violate — and
 * injects a corrective message via Pi's RPC `steer` command.
 *
 * Mechanism:
 *   1. Look up the child's stdin from async-jobs.childHandles (set during
 *      spawn by the `onStdin` hook plumbed through WorkHooks)
 *   2. Write `{ type: "steer", message }\n` to that stdin
 *   3. Pi's --mode rpc agent receives the steer and queues it as the
 *      highest-priority next-turn input
 *   4. Emit a scrollback lifecycle entry so the user sees PM's interventions
 *
 * Discipline lives in the prompt layer (#154 — PM doctrine). NO mechanical
 * caps or cooldowns in this tool — same trust model as dispatch_peek.
 *
 * Failure modes the tool returns to PM:
 *   - "no such running job <id>" — the job either never existed, or already
 *     finished (handle cleaned up on settle). PM should NOT retry.
 *   - "delivery failed: <reason>" — stdin write error (e.g., EPIPE because
 *     the child exited between lookup and write). Race condition; PM treats
 *     like "job finished".
 */

import type { Writable } from "node:stream";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { killJob } from "./async-jobs-lifecycle.ts";
import { getChildHandle, getOrchestratorActiveChild, isOrchestratorJob } from "./async-jobs.ts";
import * as lifecycle from "./lifecycle-events.ts";
import {
  type AssistantResponse,
  assistantResponse,
  assistantResponses,
  isPromiseOnlyReport,
} from "./tool-call-cap-contract.ts";
import type { DispatchResult } from "./types.ts";

interface SteerDetails {
  jobId: string;
  delivered: boolean;
  /** Display label of the steered child — set only on successful delivery. */
  label?: string;
  /** Reason for non-delivery — set when delivered=false. */
  reason?: string;
}

interface SteerResponseState {
  pending: boolean;
  previousPromise: boolean;
  ended: boolean;
  messageEndPending: boolean;
  lastSubstantiveText?: string;
}

const steerResponses = new Map<string, SteerResponseState>();

function responseState(id: string): SteerResponseState {
  let state = steerResponses.get(id);
  if (!state) {
    state = { pending: false, previousPromise: false, ended: false, messageEndPending: false };
    steerResponses.set(id, state);
  }
  return state;
}

function markSteerSent(id: string): void {
  const state = responseState(id);
  if (state.ended) return;
  // A second steer without an answer is not two promise-only answers.
  if (state.pending) state.previousPromise = false;
  state.pending = true;
}

function observeResponse(id: string, state: SteerResponseState, response: AssistantResponse): void {
  if (state.ended || !state.pending) return;
  state.pending = false;
  if (response.hasToolCall || !isPromiseOnlyReport(response.text)) {
    state.previousPromise = false;
    return;
  }
  if (state.previousPromise) {
    state.ended = true;
    killJob(id);
  } else {
    state.previousPromise = true;
  }
}

/** Observe the assistant answer to a delivered steer. Two consecutive
 * promise-only answers are the stop signal; substantive work resets it. */
export function observeSteerResponse(
  id: string,
  event: import("./pi-event-shapes.ts").PiJsonEvent,
): void {
  const state = responseState(id);
  const response = assistantResponse(event);
  if (event.type === "message_end" && event.message?.role === "assistant") {
    state.messageEndPending = true;
  }
  const responses =
    event.type === "agent_end" ? assistantResponses(event) : response ? [response] : [];
  for (const candidate of responses) {
    if (candidate.text && !isPromiseOnlyReport(candidate.text)) {
      state.lastSubstantiveText = candidate.text;
    }
  }
  if (state.ended) return;
  if (event.type === "agent_end") {
    // A normal stream already observed these messages as message_end events.
    // Only an assembled-only stream needs the agent_end response to close the
    // pending steer. In either case the boundary does not erase the streak.
    const hadMessageEnd = state.messageEndPending;
    state.messageEndPending = false;
    if (!hadMessageEnd) {
      const finalResponse = responses.at(-1);
      if (state.pending && finalResponse) observeResponse(id, state, finalResponse);
      else state.previousPromise = false;
    }
    state.pending = false;
    return;
  }
  if (response && !state.pending) {
    state.previousPromise = false;
    return;
  }
  if (response) observeResponse(id, state, response);
}

/** Test-only reset for the module-level response registry. */
export function clearSteerResponsesForTesting(): void {
  steerResponses.clear();
}

/** Restore substantive output when a forced stop left only a promise behind. */
export function clearSteerResponse(id: string): void {
  steerResponses.delete(id);
}

export function restorePartialReport(id: string, result: DispatchResult): void {
  const state = steerResponses.get(id);
  if (!state) return;
  const partial = state.lastSubstantiveText;
  clearSteerResponse(id);
  if (!partial) return;
  if (
    result.text.trim() === "" ||
    result.text === "(no output)" ||
    isPromiseOnlyReport(result.text)
  ) {
    result.text = partial;
  }
}

/**
 * The steer source a lifecycle entry is tagged with (#543 F2).
 *
 *   - "pm-tool"              — the PM's dispatch_steer tool (the original path).
 *   - "driver-loop-detector" — the work-driver's loop-detector cap (#543 F1).
 *   - "driver-budget"        — the work-driver's token-budget cap (#543 F6).
 *   - "driver-turn-nudge"    — the #546 AC4 soft turn-count nudge (opt-in via
 *                              PI_ENSEMBLE_TURN_NUDGE=1; the ~80-turn reminder
 *                              that long-dispatch mid-stream deaths are cheap
 *                              to recover from if the child writes a status
 *                              summary before it ends).
 *   - "driver-success-keyed" — the #772 success-keyed repetition counter
 *                              (re-issuing an already-successful command with
 *                              identical output — the #753 incident shape). A
 *                              distinct source from "driver-loop-detector" so
 *                              the operator can tell which counter fired: a
 *                              success-keyed steer means the child is
 *                              re-running a GREEN command, not repeating
 *                              arguments.
 *
 * The PM tool path passes "pm-tool"; the driver's caps pass the other two.
 * The tag is informational — it tells the operator WHY the child was nudged.
 */
export type SteerSource =
  /** #1991 — the budget-progress steer (`budget-progress.ts`): the child's own
   * position against its armed turn/minute bound, at half and at close-out.
   * Pinned by the same constant form `DECK_UI_STEER_SOURCE` uses, because
   * nothing here checks this union for exhaustiveness — a typo'd literal would
   * type-check and only ever show as a wrong scrollback tag. */
  | "driver-budget-progress"
  | "pm-tool"
  | "driver-loop-detector"
  | "driver-budget"
  | "driver-turn-nudge"
  /** #607 d3 — deck UI steer (user confirms a row in the interactive deck). */
  | "deck-ui"
  /** #772 — the success-keyed repetition counter's report-demanding steer. */
  | "driver-success-keyed"
  /** #799 — the slow-run watch's automatic steer (one per threshold
   * crossing; notice + steer, never a kill). */
  | "driver-slow-notice"
  /** #1560 — the per-child run bound's wrap-up steer (spawn-child-bound.ts). */
  | "driver-child-bound"
  | "driver-tool-call-cap"
  /** #1827 — the reviewer skill re-read cap's steer: the child has opened its
   * own SKILL.md past PI_ENSEMBLE_REVIEW_SKILL_READS and is told to stop
   * reading and review. Distinct from every bound's steer so the operator can
   * tell which cap is nudging (the next one is the kill). */
  | "driver-review-skill-reread"
  /** #2943 — the reviewer repeat bound's steer: the child has held ONE assistant
   * message for the first window while its tools kept running, and is told to
   * report from what it has already read. Its own tag for the same reason as the
   * re-read cap's — the operator reads which bound is nudging. */
  | "driver-review-repeat";

/**
 * A caller's steer seam. `undefined` (a seam that returns nothing) means "I
 * handled it"; an explicit `false` is the only answer that says the line did
 * NOT reach the child, which is what lets an advisory steer leave its stage
 * open and retry rather than settle a latch on a write nobody received.
 * (`void` is not written in the union: biome's `noConfusingVoidType` refuses it,
 * and a function returning nothing is assignable to `() => boolean | undefined`.)
 */
export type SteerDelivery = (message: string, source: SteerSource) => boolean | undefined;

/**
 * The driver-callable steer core (#543 F2).
 *
 * Extracted from the PM `dispatch_steer` tool's inline logic so the work-driver's
 * own caps (loop-detector, token-budget) can nudge a running child the same way
 * the PM does — without duplicating the stdin-lookup / envelope / EPIPE handling.
 *
 * Resolves BOTH direct jobIds (a single child's stdin handle) and
 * orchestrator-shaped jobIds (adversarial_loop) via `getOrchestratorActiveChild`,
 * exactly as the PM tool path does. Writes the Pi RPC envelope
 * `{ type: "steer", message }` to the resolved child's stdin and emits the
 * lifecycle 'steered' entry tagged with `source`.
 *
 * Returns `{ delivered: true, label }` on success, or `{ delivered: false,
 * reason }` when the child is gone ("no-such-job"), the orchestrator is between
 * rounds ("between-rounds"), or the stdin write failed (EPIPE — the child exited
 * between lookup and write). Never throws on delivery failure.
 */
export function steerChild(jobId: string, text: string, source: SteerSource): SteerDetails {
  // #932 — pre-write guard: a dead pipe's `destroyed` flag is set as soon
  // as the child exits (measured), long before `writableEnded` is, so the
  // guard must check it first. Returning early here keeps the NEW steer
  // off a dead pipe; the pre-attached stdin `error` listener at spawn time
  // still absorbs EPIPEs from data already queued at exit.
  // `destroyed` is a true boolean on real Writables; undefined means the
  // handle is a fake without the flag (test stubs) — treat as open.
  const stdinClosed = (stdin: Writable): boolean =>
    stdin.destroyed === true || stdin.writable === false || stdin.writableEnded === true;

  // Orchestrator-shaped jobs (adversarial_loop) don't have a stdin handle of
  // their own — the orchestrator is a function, not a Pi process. Resolve the
  // active inner child so the steer reaches the currently-running phase.
  if (isOrchestratorJob(jobId)) {
    const active = getOrchestratorActiveChild(jobId);
    if (!active) {
      return { jobId, delivered: false, reason: "between-rounds" };
    }
    if (stdinClosed(active.stdin)) {
      return { jobId, delivered: false, reason: "child stdin closed" };
    }
    try {
      active.stdin.write(`${JSON.stringify({ type: "steer", message: text })}\n`, () => {
        /* #932 — the write callback swallows the write's own error; the
            stdin `error` listener at spawn time traces it. */
      });
    } catch (err) {
      return { jobId, delivered: false, reason: (err as Error).message };
    }
    lifecycle.emitSteered(jobId, `${jobId} → ${active.label}`, active.role, text, source);
    markSteerSent(active.deckKey);
    return { jobId, delivered: true, label: active.label };
  }

  const handle = getChildHandle(jobId);
  if (!handle) {
    return { jobId, delivered: false, reason: "no-such-job" };
  }
  if (stdinClosed(handle.stdin)) {
    return { jobId, delivered: false, reason: "child stdin closed" };
  }
  try {
    handle.stdin.write(`${JSON.stringify({ type: "steer", message: text })}\n`, () => {
      /* #932 — the write callback swallows the write's own error; the
          stdin `error` listener at spawn time traces it. */
    });
  } catch (err) {
    return { jobId, delivered: false, reason: (err as Error).message };
  }
  lifecycle.emitSteered(jobId, handle.label, handle.role, text, source);
  markSteerSent(jobId);
  return { jobId, delivered: true, label: handle.label };
}

export function registerDispatchSteerTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "dispatch_steer",
    label: "Steer Running Subagent",
    description:
      "Inject a course-correction message into a currently running subagent. Use ONLY at exceptional decision points where observation (typically via dispatch_peek) suggests the agent is stuck or lost — rabbit hole, scope drift, time-box about to violate, or new user input contradicting the brief. NOT for running commentary or micromanagement; if you'd want to steer more than once on the same agent, prefer dispatch_kill + re-dispatch with a sharper brief. Every steer is logged to scrollback for user visibility. Reserve for genuine course corrections; this is the analogue of dispatch_peek's exceptional-circumstance discipline.",
    parameters: Type.Object({
      jobId: Type.String({ description: "Job id as shown by dispatch_status." }),
      message: Type.String({
        description:
          "The corrective message to inject. The subagent will treat it as highest-priority guidance, finish its current tool call, then re-evaluate its plan in light of this text.",
      }),
    }),
    async execute(_id, raw) {
      const params = raw as { jobId: string; message: string };
      // #543 F2 — the steer core (lookup + RPC envelope + EPIPE + lifecycle)
      // lives in steerChild so the driver's caps share it. The PM tool passes
      // "pm-tool" as the source; the tool's response text below keeps its
      // existing shape so PM-facing output is unchanged.
      const result = steerChild(params.jobId, params.message, "pm-tool");
      if (isOrchestratorJob(params.jobId)) {
        if (!result.delivered && result.reason === "between-rounds") {
          return {
            content: [
              {
                type: "text",
                text: `Orchestrator '${params.jobId}' is between rounds — no inner child to steer right now. Wait for the next round (use dispatch_peek to watch progress), or if the loop seems stuck end-to-end, consider dispatch_kill.`,
              },
            ],
            details: result,
          };
        }
        if (!result.delivered) {
          return {
            content: [
              {
                type: "text",
                text: `Steer delivery to orchestrator '${params.jobId}' failed: ${result.reason}. The inner child likely exited between lookup and write.`,
              },
            ],
            details: result,
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Steered orchestrator '${params.jobId}' → active inner child ${result.label}. The inner subagent will treat this as highest-priority guidance after its current tool call settles.`,
            },
          ],
          details: result,
        };
      }

      if (!result.delivered && result.reason === "no-such-job") {
        return {
          content: [
            {
              type: "text",
              text: `No such running job '${params.jobId}'. It may have already finished — call dispatch_status to confirm; if so, react to its final report instead of steering. Don't retry.`,
            },
          ],
          details: result,
        };
      }
      if (!result.delivered) {
        return {
          content: [
            {
              type: "text",
              text: `Steer delivery failed for job '${params.jobId}': ${result.reason}. The child likely exited just before the steer reached it.`,
            },
          ],
          details: result,
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Steered ${result.label} (job ${params.jobId}). The subagent will treat this as highest-priority guidance after its current tool call settles.`,
          },
        ],
        details: result,
      };
    },
  });
}

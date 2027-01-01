/** The parent-side half of a caller-supplied per-child tool-call cap. */

import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import type { SteerSource } from "./dispatch-steer.ts";
import { NO_TEXT_PLACEHOLDER } from "./lens-review-incomplete.ts";
import { LogicalToolCallCounter } from "./logical-tool-calls.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import { capsEnabled } from "./spawn-child-bound.ts";
import { killProcessTree } from "./spawn-kill.ts";
import {
  assistantResponse,
  assistantResponses,
  isPromiseOnlyReport,
  toolCallCapText,
} from "./tool-call-cap-contract.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchResult } from "./types.ts";

export { toolCallCapText } from "./tool-call-cap-contract.ts";

export const DEFAULT_TOOL_CALL_CAP_GRACE_TURNS = 3;

export function toolCallCapGraceTurns(value?: number): number {
  if (value !== undefined) {
    return Number.isSafeInteger(value) && value >= 0 ? value : DEFAULT_TOOL_CALL_CAP_GRACE_TURNS;
  }
  const raw = process.env.PI_ENSEMBLE_TOOL_CALL_CAP_GRACE_TURNS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_TOOL_CALL_CAP_GRACE_TURNS;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_TOOL_CALL_CAP_GRACE_TURNS;
}

export interface ToolCallCapSupervisor {
  observe(event: PiJsonEvent, state?: { turns: number }): void;
  apply(result: DispatchResult, appendStderr: (text: string) => void): void;
  killed(): boolean;
  stop(): void;
}

function positiveInteger(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Wire one cap into the spawn's existing per-event and result seams. The
 * counter is event-driven so it also works for callers that do not forward a
 * RunningState snapshot. */
export function createToolCallCapSupervisor(opts: {
  cap: number;
  graceTurns?: number;
  child: ChildProcess;
  onSteer?: (message: string, source: SteerSource) => unknown;
  writeSteer?: (message: string) => void;
  exited?: () => boolean;
  armBound?: () => void;
  boundArmed?: () => boolean;
  reported?: () => boolean;
  state?: () => { turns: number } | undefined;
  kill?: (child: ChildProcess) => void;
}): ToolCallCapSupervisor {
  const cap = positiveInteger(opts.cap);
  const grace = toolCallCapGraceTurns(opts.graceTurns);
  if (cap === undefined || !capsEnabled()) {
    return {
      observe: () => undefined,
      apply: () => undefined,
      killed: () => false,
      stop: () => undefined,
    };
  }
  const logicalCalls = new LogicalToolCallCounter();
  const kill = opts.kill ?? killProcessTree;
  let turns = 0;
  let capTurn: number | undefined;
  let capReached = false;
  let capSteerDelivered = false;
  let reportTurn: number | undefined;
  let killed = false;
  let done = false;
  let stopped = false;
  let lastText: string | undefined;
  let lastSubstantiveText: string | undefined;
  let messageEndPending = false;

  const currentTurn = (): number => Math.max(turns, opts.state?.()?.turns ?? 0);
  const unavailable = (): boolean =>
    stopped || done || killed || opts.exited?.() === true || opts.reported?.() === true;

  const remember = (event: PiJsonEvent): void => {
    for (const response of assistantResponses(event)) {
      if (!response.text) continue;
      lastText = response.text;
      if (!isPromiseOnlyReport(response.text)) lastSubstantiveText = response.text;
    }
  };

  const deliver = (): boolean => {
    const message = toolCallCapText(cap, grace);
    try {
      if (opts.onSteer) return opts.onSteer(message, "driver-tool-call-cap") !== false;
      if (opts.writeSteer) {
        opts.writeSteer(message);
        return true;
      }
      if (opts.child.stdin) {
        opts.child.stdin.write(`${JSON.stringify({ type: "steer", message })}\n`);
        return true;
      }
    } catch {
      // A later assistant turn retries the report demand.
    }
    return false;
  };

  const end = (): void => {
    if (unavailable() || opts.boundArmed?.() === true) return;
    killed = true;
    opts.armBound?.();
    try {
      kill(opts.child);
    } catch (err) {
      traceWarn(`tool-call-cap killProcessTree failed: ${String(err)}`);
    }
  };

  return {
    observe(event, state) {
      if (stopped) return;
      remember(event);
      let responseEvent: PiJsonEvent | undefined;
      let response: ReturnType<typeof assistantResponse>;
      if (event.type === "message_end" && event.message?.role === "assistant") {
        turns += 1;
        messageEndPending = true;
        logicalCalls.observeMessage(event.message);
        responseEvent = event;
        response = assistantResponse(event);
      } else if (event.type === "tool_execution_start") {
        logicalCalls.observeExecution(event.toolCallId, event.toolName, event.args);
      } else if (event.type === "agent_end") {
        const alreadyObserved = messageEndPending;
        messageEndPending = false;
        if (!alreadyObserved) {
          const assistantMessages = (event.messages ?? []).filter(
            (message) => message?.role === "assistant",
          );
          turns += assistantMessages.length;
          logicalCalls.observeAgentEnd(event.messages);
          const last = assistantMessages[assistantMessages.length - 1];
          if (last) {
            responseEvent = { type: "message_end", message: last };
            response = assistantResponse(responseEvent);
          }
        }
      }
      if (event.type === "agent_end" && event.willRetry !== true) done = true;
      if (state && state.turns > turns) turns = state.turns;
      const calls = logicalCalls.count;
      if (calls >= cap) capReached = true;
      if (unavailable()) return;
      const wasArmed = capTurn !== undefined;
      if (capTurn === undefined && capReached && opts.boundArmed?.() !== true) {
        // The grace clock starts at the cap even when the report steer could
        // not be delivered. A later assistant turn retries that steer.
        capTurn = currentTurn();
        capSteerDelivered = deliver();
      }
      if (wasArmed && !capSteerDelivered && responseEvent !== undefined) {
        capSteerDelivered = deliver();
      }
      if (!wasArmed || capTurn === undefined || !responseEvent || !response) return;
      const furtherTurns = currentTurn() - capTurn;
      const substantiveReport =
        !response.hasToolCall &&
        response.text.trim() !== "" &&
        !isPromiseOnlyReport(response.text) &&
        responseEvent.message?.stopReason !== "error" &&
        responseEvent.message?.stopReason !== "aborted";
      if (substantiveReport && furtherTurns >= grace && reportTurn === undefined) {
        // Give a real report at the boundary its chance to finish naturally.
        reportTurn = currentTurn();
        return;
      }
      if (
        furtherTurns >= grace &&
        (reportTurn === undefined || currentTurn() > reportTurn) &&
        (grace > 0 || furtherTurns > 0)
      ) {
        end();
      }
    },
    apply(result, appendStderr) {
      if (!capReached) return;
      if (killed) {
        if (!result.killCause || result.killCause === "abort" || result.killCause === "timeout") {
          result.killCause = "tool-call-cap";
        }
        appendStderr(
          `\n[pi-rukas] killed: tool-call cap ${cap} reached; report grace ${grace} turn(s) expired`,
        );
      }
      const partial = lastSubstantiveText ?? lastText;
      if (
        partial &&
        (result.text.trim() === "" ||
          result.text === "(no output)" ||
          result.text === NO_TEXT_PLACEHOLDER ||
          isPromiseOnlyReport(result.text))
      ) {
        result.text = partial;
      }
    },
    killed: () => killed,
    stop: () => {
      stopped = true;
    },
  };
}

/** Compatibility wiring for callers that own stdin separately from the child. */
export function wireToolCallCap(deps: {
  child: ChildProcess;
  stdin?: Writable | null;
  cap?: number;
  graceTurns?: number;
  onSteer?: (message: string, source: SteerSource) => unknown;
  armBound: () => void;
  boundArmed: () => boolean;
  reported: () => boolean;
  exited: () => boolean;
}): ToolCallCapSupervisor {
  const cap = positiveInteger(deps.cap);
  if (cap === undefined) {
    return {
      observe: () => undefined,
      apply: () => undefined,
      killed: () => false,
      stop: () => undefined,
    };
  }
  return createToolCallCapSupervisor({
    cap,
    ...(deps.graceTurns === undefined ? {} : { graceTurns: deps.graceTurns }),
    child: deps.child,
    ...(deps.onSteer ? { onSteer: deps.onSteer } : {}),
    writeSteer: (message) => {
      if (deps.stdin) deps.stdin.write(`${JSON.stringify({ type: "steer", message })}\n`);
    },
    exited: deps.exited,
    armBound: deps.armBound,
    boundArmed: deps.boundArmed,
    reported: deps.reported,
  });
}

/** The parent-side half of a caller-supplied per-child tool-call cap. */
import type { ChildProcess } from "node:child_process";
import type { SteerDelivery } from "./dispatch-steer.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import type { RunningState } from "./progress.ts";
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
  observe(event: PiJsonEvent, state: RunningState): void;
  apply(result: DispatchResult, appendStderr: (text: string) => void): void;
  killed(): boolean;
}

/**
 * Count the same live tally the slow watch and dispatch report use. The
 * child-side guard refuses calls beyond the cap; this supervisor gives the
 * child one report steer and then bounds the remaining assistant turns.
 */
export function createToolCallCapSupervisor(opts: {
  cap: number;
  graceTurns?: number;
  child: ChildProcess;
  onSteer?: SteerDelivery;
  writeSteer?: (message: string) => void;
  exited?: () => boolean;
  armBound?: () => void;
}): ToolCallCapSupervisor {
  const grace = toolCallCapGraceTurns(opts.graceTurns);
  let capTurn: number | undefined;
  let killed = false;
  let done = false;
  let reportTurn: number | undefined;
  let lastSubstantiveText: string | undefined;

  const steer = (): void => {
    const message = toolCallCapText(opts.cap);
    try {
      if (opts.onSteer) {
        const delivered = opts.onSteer(message, "driver-tool-call-cap");
        if (delivered === false) opts.writeSteer?.(message);
      } else opts.writeSteer?.(message);
    } catch {
      // The bounded stop below still owns the child if the pipe is gone.
    }
  };

  return {
    observe(event, state) {
      if (event.type === "agent_end" && event.willRetry !== true) done = true;
      const response = assistantResponse(event);
      for (const candidate of assistantResponses(event)) {
        if (candidate.text && !isPromiseOnlyReport(candidate.text)) {
          lastSubstantiveText = candidate.text;
        }
      }
      if (done || killed || opts.exited?.()) return;
      const toolCalls = Math.max(state.toolUses ?? 0, state.usage?.toolCalls ?? 0);
      if (capTurn === undefined && toolCalls >= opts.cap) {
        capTurn = state.turns;
        opts.armBound?.();
        steer();
      }
      // Only an assistant turn can advance the post-cap grace clock. A
      // text-only substantive answer gets one pass at the boundary so its
      // agent_end can arrive; a later non-report turn still takes the kill path.
      if (event.type !== "message_end" || !response) return;
      if (
        capTurn !== undefined &&
        state.turns > capTurn &&
        state.turns - capTurn >= grace &&
        reportTurn === undefined &&
        !response.hasToolCall &&
        response.text.trim() !== "" &&
        !isPromiseOnlyReport(response.text)
      ) {
        reportTurn = state.turns;
        return;
      }
      if (
        capTurn !== undefined &&
        state.turns - capTurn >= grace &&
        (grace > 0 || state.turns > capTurn)
      ) {
        killed = true;
        opts.armBound?.();
        try {
          killProcessTree(opts.child);
        } catch (err) {
          traceWarn(`tool-call-cap killProcessTree failed: ${String(err)}`);
        }
      }
    },
    apply(result, appendStderr) {
      if (capTurn === undefined) return;
      if (killed) {
        if (!result.killCause || result.killCause === "abort" || result.killCause === "timeout") {
          result.killCause = "tool-call-cap";
        }
        appendStderr(
          `\n[pi-rukas] killed: tool-call cap ${opts.cap} reached; report grace ${grace} turn(s) expired`,
        );
      }
      if (
        lastSubstantiveText &&
        (result.text.trim() === "" ||
          result.text === "(no output)" ||
          isPromiseOnlyReport(result.text))
      ) {
        result.text = lastSubstantiveText;
      }
    },
    killed: () => killed,
  };
}

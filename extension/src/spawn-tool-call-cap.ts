/** A caller-supplied per-child tool-call ceiling: steer at the ceiling, then
 * end a bounded number of assistant turns later if the child keeps going. */

import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import type { SteerDelivery } from "./dispatch-steer.ts";
import { LogicalToolCallCounter } from "./logical-tool-calls.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import { capsEnabled } from "./spawn-child-bound.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { isPromiseOnlyReport, noteSteer } from "./steer-reply-watch.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchResult } from "./types.ts";

export const DEFAULT_TOOL_CALL_CAP_GRACE_TURNS = 5;

export function toolCallCapText(cap: number, graceTurns: number): string {
  return `You have reached your tool-call cap of ${cap}. Stop starting new work and send your partial report now. I will stop this child after ${graceTurns} further turn(s) if it does not report.`;
}

export interface ToolCallCapDeps {
  child: ChildProcess;
  stdin?: Writable | null;
  cap?: number;
  graceTurns?: number;
  onSteer?: SteerDelivery;
  armBound: () => void;
  boundArmed: () => boolean;
  reported: () => boolean;
  exited: () => boolean;
}

export interface ToolCallCapBound {
  observe(event: PiJsonEvent | null): void;
  apply(result: DispatchResult, appendStderr: (text: string) => void): void;
  killed(): boolean;
}

function positiveInteger(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** Wire one cap into the spawn's existing per-event and result seams. The
 * counter is event-driven so it also works for callers that do not forward a
 * RunningState snapshot. */
export function wireToolCallCap(deps: ToolCallCapDeps): ToolCallCapBound {
  const cap = positiveInteger(deps.cap);
  if (!cap || !capsEnabled()) {
    return {
      observe: () => undefined,
      apply: () => undefined,
      killed: () => false,
    };
  }
  const graceTurns =
    deps.graceTurns !== undefined && Number.isSafeInteger(deps.graceTurns) && deps.graceTurns >= 0
      ? deps.graceTurns
      : DEFAULT_TOOL_CALL_CAP_GRACE_TURNS;
  let turns = 0;
  const logicalCalls = new LogicalToolCallCounter();
  let triggered = false;
  let killed = false;
  let capTurn = 0;
  let steerSent = false;
  let lastText = "";

  const deliver = (): void => {
    const message = toolCallCapText(cap, graceTurns);
    try {
      let delivered = false;
      if (deps.onSteer) {
        delivered = deps.onSteer(message, "driver-tool-call-cap") !== false;
      } else if (deps.stdin) {
        deps.stdin.write(`${JSON.stringify({ type: "steer", message })}\n`);
        delivered = true;
      }
      steerSent = delivered;
      if (delivered && deps.stdin) noteSteer(deps.stdin);
    } catch {
      // The bounded end still owns the child if the courtesy steer cannot land.
    }
  };
  const end = (): void => {
    if (killed || deps.exited() || deps.reported() || deps.boundArmed()) return;
    killed = true;
    deps.armBound();
    try {
      killProcessTree(deps.child);
    } catch (err) {
      traceWarn(`tool-call cap killProcessTree failed: ${String(err)}`);
    }
  };

  return {
    killed: () => killed,
    observe: (event) => {
      if (!event || killed || deps.exited()) return;
      const assistant = event.type === "message_end" && event.message?.role === "assistant";
      if (assistant) {
        turns += 1;
        logicalCalls.observeMessage(event.message);
        for (const block of event.message?.content ?? []) {
          if (
            block.type === "text" &&
            typeof block.text === "string" &&
            (!isPromiseOnlyReport(block.text) || lastText === "")
          ) {
            lastText = block.text;
          }
        }
      }
      if (event.type === "tool_execution_start") {
        logicalCalls.observeExecution(event.toolCallId, event.toolName, event.args);
      }
      const calls = logicalCalls.count;
      if (!triggered) {
        if (deps.boundArmed() || calls < cap) return;
        triggered = true;
        capTurn = turns;
        deliver();
      } else if (!steerSent && assistant) {
        deliver();
      }
      if (triggered && assistant && turns > capTurn && !deps.reported()) {
        if (graceTurns === 0 || turns - capTurn >= graceTurns) end();
      }
    },
    apply: (result, appendStderr) => {
      if (!killed) return;
      if (!result.killCause) result.killCause = "child-bound";
      if (
        !result.text?.trim() ||
        result.text === "(no output)" ||
        isPromiseOnlyReport(result.text)
      ) {
        if (lastText) result.text = lastText;
      }
      appendStderr(
        `\n[pi-rukas] stopped at the caller's tool-call cap (${cap}); partial output retained`,
      );
    },
  };
}

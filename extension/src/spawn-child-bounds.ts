/** Generic per-child bounds sharing the spawn's existing observer/result seams. */

import type { ChildProcess } from "node:child_process";
import type { PiJsonEvent, SpawnOptions } from "./pi-event-shapes.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { wireToolCallCap } from "./spawn-tool-call-cap.ts";
import { isPromiseOnlyReport, observeSteerReply, watchSteerReplies } from "./steer-reply-watch.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchResult } from "./types.ts";

export interface ChildBoundsDeps {
  child: ChildProcess;
  opts: Pick<SpawnOptions, "toolCallCap" | "maxToolCalls" | "toolCallCapGraceTurns" | "onSteer">;
  armBound: () => void;
  boundArmed: () => boolean;
  reported: () => boolean;
  exited: () => boolean;
}

export interface ChildBounds {
  observe(event: PiJsonEvent | null): void;
  apply(result: DispatchResult, appendStderr: (text: string) => void): void;
  stop(): void;
}

/** The tool-call cap and the two-promise steer bound are independent of the
 * reviewer-only bounds, but use the same hot event and post-attribution paths. */
export function wireChildBounds(deps: ChildBoundsDeps): ChildBounds {
  const stdin = deps.child.stdin;
  const cap = wireToolCallCap({
    child: deps.child,
    stdin,
    cap: deps.opts.toolCallCap ?? deps.opts.maxToolCalls,
    graceTurns: deps.opts.toolCallCapGraceTurns,
    ...(deps.opts.onSteer ? { onSteer: deps.opts.onSteer } : {}),
    armBound: deps.armBound,
    boundArmed: deps.boundArmed,
    reported: deps.reported,
    exited: deps.exited,
  });
  let steerEnded = false;
  let lastText = "";
  const stopSteerWatch = watchSteerReplies(stdin, () => {
    if (steerEnded || cap.killed() || deps.exited() || deps.reported() || deps.boundArmed()) return;
    steerEnded = true;
    deps.armBound();
    try {
      killProcessTree(deps.child);
    } catch (err) {
      traceWarn(`steer-reply bound killProcessTree failed: ${String(err)}`);
    }
  });
  return {
    observe: (event) => {
      observeSteerReply(stdin, event);
      cap.observe(event);
      if (event?.type === "message_end" && event.message?.role === "assistant") {
        for (const block of event.message.content ?? []) {
          if (
            block.type === "text" &&
            typeof block.text === "string" &&
            (!isPromiseOnlyReport(block.text) || lastText === "")
          ) {
            lastText = block.text;
          }
        }
      }
    },
    apply: (result, appendStderr) => {
      cap.apply(result, appendStderr);
      if (!steerEnded) return;
      if (!result.killCause) result.killCause = "child-bound";
      if (
        (!result.text?.trim() ||
          result.text === "(no output)" ||
          isPromiseOnlyReport(result.text)) &&
        lastText
      ) {
        result.text = lastText;
      }
      appendStderr(
        "\n[pi-rukas] stopped after two steer replies that only promised a report; partial output retained",
      );
    },
    stop: stopSteerWatch,
  };
}

/** Per-child activity bounds: a caller's tool-call ceiling and the two
 * promise-only replies that follow a steer. */

import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import type { SteerSource } from "./dispatch-steer.ts";
import { NO_TEXT_PLACEHOLDER } from "./lens-review-incomplete.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import { capsEnabled } from "./spawn-child-bound.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { type ToolCallCapSupervisor, createToolCallCapSupervisor } from "./spawn-tool-call-cap.ts";
import {
  noteSteer,
  observeSteerReply,
  registerSteerObserver,
  watchSteerReplies,
} from "./steer-reply-watch.ts";
import { assistantResponses, isPromiseOnlyReport } from "./tool-call-cap-contract.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchResult } from "./types.ts";

export interface ActivityRunningState {
  turns: number;
  toolCalls: number;
}

export interface ActivitySupervision {
  observeEvent(event: PiJsonEvent): void;
  observeSteer(message: string, source: SteerSource): void;
  apply(result: DispatchResult, appendStderr: (text: string) => void): void;
  stop(): void;
  killedByToolCap(): boolean;
  readonly toolCallCap: ToolCallCapSupervisor;
}

export function createActivitySupervision(deps: {
  child: ChildProcess;
  stdin?: Writable | null;
  /** Ops retains the existing exemption from dispatch-cap kills. */
  role?: string;
  state: () => ActivityRunningState;
  /** Absent or non-positive disables only the tool-call ceiling. */
  cap?: number;
  /** Further assistant turns allowed after the cap steer (default 3). */
  graceTurns?: number;
  onSteer?: (message: string, source: SteerSource) => unknown;
  armBound: () => void;
  boundArmed?: () => boolean;
  exited: () => boolean;
  reported?: () => boolean;
  /** Test seam; production uses the process-group kill. */
  kill?: (child: ChildProcess) => void;
}): ActivitySupervision {
  const enabled = capsEnabled() && deps.role !== "ops";
  const kill = deps.kill ?? killProcessTree;
  const cap = createToolCallCapSupervisor({
    cap: deps.cap ?? 0,
    ...(deps.graceTurns === undefined ? {} : { graceTurns: deps.graceTurns }),
    child: deps.child,
    ...(deps.onSteer ? { onSteer: deps.onSteer } : {}),
    state: () => ({ turns: deps.state().turns }),
    exited: deps.exited,
    armBound: deps.armBound,
    boundArmed: deps.boundArmed,
    reported: deps.reported,
    kill,
  });
  if (!enabled) {
    return {
      observeEvent: () => undefined,
      observeSteer: () => undefined,
      apply: () => undefined,
      stop: () => cap.stop(),
      killedByToolCap: () => false,
      toolCallCap: cap,
    };
  }

  let promiseEnded = false;
  let stopped = false;
  let lastText: string | undefined;
  let lastSubstantiveText: string | undefined;
  const unavailable = (): boolean =>
    stopped ||
    promiseEnded ||
    cap.killed() ||
    deps.exited() ||
    deps.reported?.() === true ||
    deps.boundArmed?.() === true;

  const endForPromises = (): void => {
    if (unavailable()) return;
    promiseEnded = true;
    deps.armBound();
    try {
      kill(deps.child);
    } catch (err) {
      traceWarn(`activity promise-only kill failed: ${String(err)}`);
    }
  };
  const stopWatch = watchSteerReplies(deps.stdin, endForPromises);
  const observeSteer = (message: string, source: SteerSource): void => {
    noteSteer(deps.stdin, message, source);
  };
  const unregister = deps.stdin ? registerSteerObserver(deps.stdin, observeSteer) : () => undefined;

  return {
    toolCallCap: cap,
    observeEvent(event) {
      if (stopped) return;
      try {
        for (const response of assistantResponses(event)) {
          if (!response.text) continue;
          lastText = response.text;
          if (!isPromiseOnlyReport(response.text)) lastSubstantiveText = response.text;
        }
        cap.observe(event);
        // The raw observer runs before progress-driven steers, so the turn that
        // triggered a steer cannot be mistaken for its answer.
        observeSteerReply(deps.stdin, event);
      } catch (err) {
        traceWarn(`activity observer failed: ${String(err)}`);
      }
    },
    observeSteer,
    apply(result, appendStderr) {
      cap.apply(result, appendStderr);
      if (!promiseEnded) return;
      // A forced stop after promises is an incomplete result, not a reported
      // completion. Keep any existing failure cause, but never call it done.
      result.ok = false;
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
      appendStderr(
        "\n[pi-rukas] ended the child after two promise-only replies to steers; partial output retained",
      );
    },
    stop() {
      stopped = true;
      unregister();
      stopWatch();
      cap.stop();
    },
    killedByToolCap: () => cap.killed(),
  };
}

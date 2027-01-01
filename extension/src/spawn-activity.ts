/**
 * Per-child activity bounds: a caller's tool-call ceiling and the two
 * promise-only replies that follow a steer. The spawn feeds every parsed event
 * here; the module owns the decision, while the other supervisors keep their
 * existing kill and attribution paths.
 */

import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import type { SteerSource } from "./dispatch-steer.ts";
import type { PiContentBlock, PiJsonEvent } from "./pi-event-shapes.ts";
import type { RoleName } from "./roles.ts";
import { killProcessTree } from "./spawn-kill.ts";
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
}

type SteerObserver = (message: string, source: SteerSource) => void;
const steerObservers = new WeakMap<Writable, Set<SteerObserver>>();

/** Observe steers delivered through the dispatch registry without coupling the
 * registry to a particular spawn. */
export function registerSteerObserver(stdin: Writable, observer: SteerObserver): () => void {
  let observers = steerObservers.get(stdin);
  if (!observers) {
    observers = new Set();
    steerObservers.set(stdin, observers);
  }
  observers.add(observer);
  return () => {
    observers.delete(observer);
    if (observers.size === 0) steerObservers.delete(stdin);
  };
}

/** Called by `steerChild` after a successful RPC write. */
export function notifySteer(stdin: Writable, message: string, source: SteerSource): void {
  for (const observer of steerObservers.get(stdin) ?? []) {
    try {
      observer(message, source);
    } catch {
      // Observation must never make a delivered steer fail.
    }
  }
}

/** A short, report-only acknowledgement, not a substantive answer. */
export function isPromiseOnlyReport(text: string): boolean {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > 180) return false;
  if (
    /\b(?:continue|keep working|start|run|read|check|test|investigate|analy[sz]e|edit)\b/i.test(
      normalized,
    )
  ) {
    return false;
  }
  return /^(?:i(?:\s+am|['’]m|['’]ll|\s+will)?\s+)?(?:(?:going to|about to|just|be)\s+)?(?:write|writing|send|sending|provide|providing|report|reporting|summariz(?:e|ing)|compile|compiling|finish|finishing|wrap(?:ing)?(?:\s+up)?|get|getting|prepare|preparing)(?:\s+(?:(?:the|a|an)\s+)?(?:report|summary|findings?|results?|answer|status))?(?:\s+(?:now|please|up))?[\s.!;:,…-]*$/i.test(
    normalized,
  );
}

function contentText(blocks: readonly PiContentBlock[]): string {
  return blocks
    .filter(
      (block): block is PiContentBlock & { type: "text"; text: string } =>
        block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n\n")
    .trim();
}

export function createActivitySupervision(deps: {
  child: ChildProcess;
  stdin: Writable;
  /** Ops retains the existing exemption from dispatch-cap kills. */
  role?: RoleName;
  state: () => ActivityRunningState;
  /** Absent or non-positive disables only the tool-call ceiling. */
  cap?: number;
  /** Further assistant turns allowed after the cap steer (default 5). */
  graceTurns?: number;
  onSteer?: (message: string, source: SteerSource) => void;
  armBound: () => void;
  boundArmed?: () => boolean;
  exited: () => boolean;
  reported?: () => boolean;
  /** Test seam; production uses the process-group kill. */
  kill?: (child: ChildProcess) => void;
}): ActivitySupervision {
  const enabled = process.env.PI_ENSEMBLE_DISPATCH_CAPS !== "0" && deps.role !== "ops";
  const cap = enabled && deps.cap !== undefined && deps.cap > 0 ? deps.cap : undefined;
  const graceTurns = deps.graceTurns !== undefined && deps.graceTurns > 0 ? deps.graceTurns : 5;
  const kill = deps.kill ?? killProcessTree;
  let stopped = false;
  let capArmed = false;
  let capAtTurn = 0;
  let capKilled = false;
  let promiseEnded = false;
  /** Steers delivered after a turn ends belong to the next assistant turn. */
  let pendingSteerTurns: number[] = [];
  let promiseReplies = 0;
  let lastText: string | undefined;
  let lastSubstantiveText: string | undefined;

  const unavailable = (): boolean =>
    !enabled ||
    stopped ||
    deps.exited() ||
    deps.reported?.() === true ||
    deps.boundArmed?.() === true;

  const writeSteer = (message: string): void => {
    try {
      if (deps.onSteer) deps.onSteer(message, "driver-tool-call-cap");
      else deps.stdin.write(`${JSON.stringify({ type: "steer", message })}\n`);
    } catch (err) {
      traceWarn(`activity steer failed: ${String(err)}`);
    }
  };

  const end = (kind: "cap" | "promise"): void => {
    if (unavailable()) return;
    if (kind === "cap") capKilled = true;
    else promiseEnded = true;
    deps.armBound();
    try {
      kill(deps.child);
    } catch (err) {
      traceWarn(`activity ${kind} kill failed: ${String(err)}`);
    }
  };

  const maybeArmCap = (turn: number): void => {
    if (cap === undefined || capArmed || unavailable()) return;
    if (deps.state().toolCalls < cap) return;
    capArmed = true;
    capAtTurn = turn;
    writeSteer(
      `You have reached your tool-call cap of ${cap}. Stop starting new tool calls and send your partial report now. You will be stopped after ${graceTurns} further assistant turn(s) if you do not finish.`,
    );
  };

  const observeAssistant = (blocks: readonly PiContentBlock[], turn: number): void => {
    const text = contentText(blocks);
    if (text) lastText = text;
    const hasTool = blocks.some((block) => block.type === "toolCall");
    const promiseOnly = !hasTool && isPromiseOnlyReport(text);
    if (text && !promiseOnly) lastSubstantiveText = text;
    maybeArmCap(turn);
    if (capArmed && !capKilled && turn > capAtTurn && turn - capAtTurn >= graceTurns) {
      end("cap");
      return;
    }
    if (stopped) return;
    if (hasTool) {
      // Tool work answers only steers from earlier turns. A steer delivered
      // after this turn's progress callback is still waiting for a reply.
      pendingSteerTurns = pendingSteerTurns.filter((steerTurn) => steerTurn >= turn);
      promiseReplies = 0;
      return;
    }
    if (!text) return;
    const eligibleSteer = pendingSteerTurns.findIndex((steerTurn) => steerTurn < turn);
    if (eligibleSteer < 0) {
      // An unsolicited promise is ignored; an unsolicited substantive reply
      // is work and breaks the previous promise-only sequence.
      if (!promiseOnly) promiseReplies = 0;
      return;
    }
    if (!promiseOnly) {
      // A substantive answer ends the sequence; do not let older queued
      // steers combine with later promises into a false two-reply kill.
      pendingSteerTurns = pendingSteerTurns.filter((steerTurn) => steerTurn >= turn);
      promiseReplies = 0;
      return;
    }
    pendingSteerTurns.splice(eligibleSteer, 1);
    promiseReplies += 1;
    if (promiseReplies >= 2) end("promise");
  };

  const observeEvent = (event: PiJsonEvent): void => {
    if (!enabled || stopped) return;
    try {
      const message = event.message;
      if (message?.role === "assistant" && Array.isArray(message.content)) {
        const blocks = message.content as PiContentBlock[];
        const text = contentText(blocks);
        if (text) lastText = text;
        if (event.type === "message_end") observeAssistant(blocks, deps.state().turns);
      } else if (event.type === "tool_execution_start") {
        maybeArmCap(deps.state().turns);
      } else if (event.type === "agent_end" && Array.isArray(event.messages)) {
        // The final agent_end can be the only place a killed child's last
        // assistant text survives. Remember it without treating it as a steer
        // reply (a final report is allowed to finish naturally).
        for (const candidate of event.messages) {
          if (candidate?.role === "assistant" && Array.isArray(candidate.content)) {
            const blocks = candidate.content as PiContentBlock[];
            const text = contentText(blocks);
            if (text) {
              lastText = text;
              const hasTool = blocks.some((block) => block.type === "toolCall");
              if (hasTool || !isPromiseOnlyReport(text)) lastSubstantiveText = text;
            }
          }
        }
      }
    } catch (err) {
      traceWarn(`activity observer failed: ${String(err)}`);
    }
  };

  const observeSteer = (message: string, source: SteerSource): void => {
    if (!enabled || stopped || unavailable() || source === "driver-tool-call-cap") return;
    pendingSteerTurns.push(deps.state().turns);
    void message;
  };
  const unregister = registerSteerObserver(deps.stdin, observeSteer);

  return {
    observeEvent,
    observeSteer,
    apply: (result, appendStderr) => {
      if (!enabled) return;
      if (
        capKilled &&
        (!result.killCause || result.killCause === "timeout" || result.killCause === "abort")
      ) {
        result.killCause = "tool-call-cap";
      }
      if (promiseEnded && !result.killCause) {
        result.endedAsDone = "reported";
        result.ok = !result.errorStop;
      }
      const partialText = lastSubstantiveText ?? lastText;
      const resultHasLatestText =
        !!result.text &&
        result.text !== "(no output)" &&
        ((lastText !== undefined && result.text.includes(lastText)) ||
          (partialText !== undefined && result.text.includes(partialText)));
      if ((capKilled || promiseEnded) && partialText && !resultHasLatestText) {
        result.text = partialText;
      }
      if (capKilled) {
        appendStderr(
          `\n[pi-rukas] ended the child at its tool-call cap (${cap}); partial output retained`,
        );
      }
      if (promiseEnded) {
        appendStderr(
          "\n[pi-rukas] ended the child after two promise-only replies to steers; partial output retained",
        );
      }
    },
    stop: () => {
      stopped = true;
      unregister();
    },
    killedByToolCap: () => capKilled,
  };
}

/** Detect a child that answers two report-demanding steers with promises only. */

import type { Writable } from "node:stream";
import type { SteerSource } from "./dispatch-steer.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import {
  assistantResponse,
  isPromiseOnlyReport,
  isReportDemandingSteer,
} from "./tool-call-cap-contract.ts";

export { isPromiseOnlyReport } from "./tool-call-cap-contract.ts";

interface SteerReplyState {
  awaitingReply: boolean;
  awaitingTurn: number;
  promiseReplies: number;
  ended: boolean;
  turns: number;
  messageEndPending: boolean;
  /** Promise answers in the current, not-yet-confirmed segment. */
  pendingPromises: number;
  onEnd: () => void;
}

const states = new WeakMap<Writable, SteerReplyState>();

type SteerObserver = (message: string, source: SteerSource) => void;
const steerObservers = new WeakMap<Writable, Set<SteerObserver>>();

/** Observe steers delivered through the dispatch registry without coupling
 * the registry to a particular spawn. */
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

/** Register the per-stdin reply watch. The returned cleanup is optional for
 * spawn lifetimes: the WeakMap does not keep a settled child alive. */
export function watchSteerReplies(
  stdin: Writable | null | undefined,
  onEnd: () => void,
): () => void {
  if (!stdin) return () => {};
  const state: SteerReplyState = {
    awaitingReply: false,
    awaitingTurn: 0,
    promiseReplies: 0,
    ended: false,
    turns: 0,
    messageEndPending: false,
    pendingPromises: 0,
    onEnd,
  };
  states.set(stdin, state);
  return () => {
    if (states.get(stdin) === state) states.delete(stdin);
  };
}

/** Called by the steer core after a successful RPC write. */
export function noteSteer(
  stdin: Writable | null | undefined,
  message?: string,
  source?: SteerSource,
): void {
  if (
    !stdin ||
    source === "driver-tool-call-cap" ||
    source === "driver-slow-notice" ||
    source === "driver-turn-nudge"
  )
    return;
  if (message !== undefined && !isReportDemandingSteer(message)) return;
  const state = states.get(stdin);
  if (!state || state.ended) return;
  // A new steer confirms the preceding answer for reply-streak purposes,
  // unless that answer is still waiting for its segment boundary.
  if (state.promiseReplies < 2) state.pendingPromises = 0;
  // A second steer before an answer is not two promise-only answers.
  if (state.awaitingReply) state.promiseReplies = 0;
  state.awaitingReply = true;
  state.awaitingTurn = state.turns;
}

function answer(state: SteerReplyState, event: PiJsonEvent): void {
  const response = assistantResponse(event);
  if (!response) return;
  // Once a segment boundary has been seen, a message_end is provisional
  // until agent_end says whether this segment will be replayed. The
  // message_end-only compatibility path remains synchronous.
  const deferEnd = !state.messageEndPending || state.pendingPromises > 0;
  state.turns += 1;
  state.messageEndPending = true;
  const message = event.message;
  if (message?.stopReason === "error" || message?.stopReason === "aborted") return;
  if (response.hasToolCall) {
    state.awaitingReply = false;
    state.promiseReplies = 0;
    return;
  }
  if (!state.awaitingReply || state.turns <= state.awaitingTurn) {
    state.promiseReplies = 0;
    return;
  }
  state.awaitingReply = false;
  if (!isPromiseOnlyReport(response.text)) {
    state.promiseReplies = 0;
    return;
  }
  state.promiseReplies += 1;
  state.pendingPromises += 1;
  if (state.promiseReplies < 2 || deferEnd) return;
  state.ended = true;
  try {
    state.onEnd();
  } catch {
    // A broken end seam must not take down the child's event stream.
  }
}

/** Observe one parsed child event. Only an assistant reply following a steer
 * participates; ordinary turns cannot accidentally end a child. */
export function observeSteerReply(
  stdin: Writable | null | undefined,
  event: PiJsonEvent | null,
): void {
  if (!stdin || !event) return;
  const state = states.get(stdin);
  if (!state || state.ended) return;
  if (event.type === "message_end" && event.message?.role === "assistant") {
    answer(state, event);
    return;
  }
  if (event.type !== "agent_end") return;
  // A retrying segment is about to be replayed, not a completed answer.
  // Roll back only promise answers from that segment; earlier confirmed
  // answers remain part of the streak.
  if (event.willRetry === true) {
    if (state.pendingPromises > 0) {
      state.promiseReplies = Math.max(0, state.promiseReplies - state.pendingPromises);
      state.awaitingReply = true;
      state.awaitingTurn = state.turns;
    }
    state.pendingPromises = 0;
    state.messageEndPending = false;
    return;
  }
  // A normal stream already observed these messages as message_end events.
  // The boundary alone is not an answer and must not erase the streak.
  if (state.messageEndPending) {
    const shouldEnd = state.promiseReplies >= 2 && state.pendingPromises > 0;
    state.messageEndPending = false;
    state.pendingPromises = 0;
    if (shouldEnd) {
      state.ended = true;
      try {
        state.onEnd();
      } catch {
        // The child's stream is more important than a broken observer.
      }
    }
    return;
  }
  const messages = event.messages ?? [];
  const last = [...messages].reverse().find((message) => message?.role === "assistant");
  if (!last) return;
  const responseEvent: PiJsonEvent = { type: "message_end", message: last };
  const response = assistantResponse(responseEvent);
  if (!response) return;
  state.turns += 1;
  if (last.stopReason === "error" || last.stopReason === "aborted") return;
  if (response.hasToolCall) {
    state.awaitingReply = false;
    state.promiseReplies = 0;
    return;
  }
  if (!state.awaitingReply || state.turns <= state.awaitingTurn) {
    state.promiseReplies = 0;
    return;
  }
  state.awaitingReply = false;
  if (!isPromiseOnlyReport(response.text)) {
    state.promiseReplies = 0;
    return;
  }
  state.promiseReplies += 1;
  if (state.promiseReplies >= 2) {
    state.ended = true;
    try {
      state.onEnd();
    } catch {
      // The child's stream is more important than a broken observer.
    }
  }
}

/** Detect a child that answers two report-demanding steers with promises only. */

import type { Writable } from "node:stream";
import type { PiJsonEvent } from "./pi-event-shapes.ts";

interface SteerReplyState {
  awaitingReply: boolean;
  promiseReplies: number;
  ended: boolean;
  onEnd: () => void;
}

const states = new WeakMap<Writable, SteerReplyState>();

/** A short reply that only says the report is coming, rather than delivering
 * one. Tool calls make the turn work, even when its text is such a promise. */
export function isPromiseOnlyReport(text: string): boolean {
  let value = text
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "")
    .trim();
  value = value
    .replace(/^(?:okay|ok|sure|certainly)[, ]+/, "")
    .replace(/^one moment[,!]?\s+/, "")
    .replace(
      /^i(?:'m| am) (?=writing|preparing|drafting|compiling|providing|giving|sending|delivering|sharing)/,
      "",
    )
    .replace(/[, ]+then (?:stop|end)$/, "")
    .trim();
  if (!value || value.length > 240) return false;
  const report = "(?:final )?(?:report|status|summary|answer|findings|response|update)";
  const when = "(?:\\s+(?:now|shortly|soon|next))?(?:\\s+again)?";
  const patterns = [
    new RegExp(
      `^(?:i(?:'ll| will| am going to|'m going to)|writing|preparing|drafting|compiling|providing|giving|sending|delivering|sharing)(?:\\s+(?:the|my|our))?\\s+${report}${when}$`,
    ),
    new RegExp(
      `^i(?:'ll| will| am going to|'m going to) (?:write|prepare|draft|provide|send|deliver|share)(?:\\s+(?:the|my|our))?\\s+${report}${when}$`,
    ),
    new RegExp(`^i(?:'ll| will) get back to you with(?:\\s+(?:the|my|our))?\\s+${report}${when}$`),
    new RegExp(`^i(?:'ll| will) (?:report|status|summary|answer|findings)${when}$`),
    /^(?:report|status|summary|answer|findings) (?:now|shortly|soon)$/,
  ];
  return patterns.some((pattern) => pattern.test(value));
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
    promiseReplies: 0,
    ended: false,
    onEnd,
  };
  states.set(stdin, state);
  return () => {
    if (states.get(stdin) === state) states.delete(stdin);
  };
}

/** Called by the steer core after a successful RPC write. */
export function noteSteer(stdin: Writable | null | undefined): void {
  if (!stdin) return;
  const state = states.get(stdin);
  if (state && !state.ended) state.awaitingReply = true;
}

/** Observe one parsed child event. Only an assistant reply following a steer
 * participates; ordinary turns cannot accidentally end a child. */
export function observeSteerReply(
  stdin: Writable | null | undefined,
  event: PiJsonEvent | null,
): void {
  if (!stdin) return;
  const state = states.get(stdin);
  if (!state || state.ended || !state.awaitingReply || event?.type !== "message_end") return;
  const message = event.message;
  if (message?.role !== "assistant") return;
  const blocks = Array.isArray(message.content) ? message.content : [];
  if (blocks.some((block) => block.type === "toolCall")) {
    state.awaitingReply = false;
    state.promiseReplies = 0;
    return;
  }
  const text = blocks
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("\n");
  state.awaitingReply = false;
  if (!isPromiseOnlyReport(text)) {
    state.promiseReplies = 0;
    return;
  }
  state.promiseReplies += 1;
  if (state.promiseReplies < 2) return;
  state.ended = true;
  try {
    state.onEnd();
  } catch {
    // A broken end seam must not take down the child's event stream.
  }
}

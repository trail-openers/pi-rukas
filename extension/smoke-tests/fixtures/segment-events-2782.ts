#!/usr/bin/env bun
/**
 * Fixture for #2782: the `agent_end` shapes Pi emits across a retried request.
 *
 * Pi's `runAgentLoopContinue` starts each in-process retry with a NEW message list,
 * so every `agent_end` carries only the messages produced since the previous one, and
 * `willRetry: true` says the segment in hand is about to be replayed. The two suites
 * of this issue drive the real spawn and the real fold over these shapes, and both
 * read the same assistant / toolResult shapes Pi's provider layer produces — a 429 is
 * a synthetic assistant turn with `stopReason: "error"`, empty content and the status
 * in `errorMessage` (pi-ai's `anthropic.js` / `openai-completions.js`).
 *
 * Hand-built rather than recorded because the offline suite runs no model: what these
 * carry is the SHAPE the accumulator reads, and each builder states the field that
 * makes the shape, so a drift between them and the fold is visible in one place.
 */

import type { PiJsonEvent, PiMessage } from "../../src/pi-event-shapes.ts";

/** An assistant turn that made one tool call — Pi's `stopReason: "toolUse"` turn. */
export function call(id: string, name: string, args: Record<string, unknown>): PiMessage {
  return {
    role: "assistant",
    model: "test-model",
    provider: "test",
    api: "anthropic-messages",
    stopReason: "toolUse",
    usage: { input: 10, output: 5 },
    content: [{ type: "toolCall", id, name, arguments: args }],
  };
}

/** An assistant turn whose tool call Pi stamped no id for — unidentifiable, so none
 * of these merges with another, which is what distinguishes them from `call`. */
export function callNoId(name: string, args: Record<string, unknown>): PiMessage {
  return {
    role: "assistant",
    model: "test-model",
    stopReason: "toolUse",
    usage: { input: 1, output: 1 },
    content: [{ type: "toolCall", name, arguments: args }],
  };
}

/** The result the child received for `call(id, name, …)`. */
export function result(id: string, name: string, isError: boolean, text: string): PiMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: name,
    isError,
    content: [{ type: "text", text }],
  };
}

/** An assistant turn that said something — the shape `DispatchResult.text` is built from. */
export function said(text: string, stopReason = "end_turn"): PiMessage {
  return {
    role: "assistant",
    model: "test-model",
    provider: "test",
    api: "anthropic-messages",
    stopReason,
    usage: { input: 2, output: 3 },
    content: [{ type: "text", text }],
  };
}

/** A provider failure the way pi-ai records one: a synthetic turn, `stopReason:
 * "error"`, empty content, and the status text in `errorMessage`. The fold reads no
 * calls out of it — an error turn ran none of the calls its blocks name. */
export function errored(message: string): PiMessage {
  return {
    role: "assistant",
    model: "test-model",
    provider: "test",
    stopReason: "error",
    errorMessage: message,
    content: [],
  };
}

/** One segment as the child prints it. `willRetry` is omitted, not false, when the
 * segment is final — Pi stamps the flag only on a retry boundary. */
export function END(messages: PiMessage[], willRetry?: boolean): PiJsonEvent {
  return {
    type: "agent_end",
    messages,
    ...(willRetry === undefined ? {} : { willRetry }),
  };
}

/** The same events as the JSONL lines the stub child prints, in order. */
export function linesOf(events: readonly unknown[]): string[] {
  return events.map((e) => JSON.stringify(e));
}

/** The names on `toolUses`, in order — the shape every reader walks. */
export function names(toolUses: readonly unknown[]): string[] {
  return toolUses.map((tu) => (tu as { name?: string }).name ?? "");
}

/** The ids on `toolResults`, in order. */
export function rows(r: { toolResults?: Array<{ toolCallId: string }> }): string {
  return (r.toolResults ?? []).map((x) => x.toolCallId).join();
}

/** One `toolUses` entry as a caller identifies it: what it ran, and on what. */
export function describeCalls(toolUses: readonly unknown[]): string {
  return toolUses
    .map((tu) => {
      const b = tu as { name?: string; arguments?: Record<string, unknown> };
      return `${b.name ?? "?"}(${JSON.stringify(b.arguments ?? {})})`;
    })
    .join(", ");
}

/**
 * A JSON value reduced to a canonical string: object keys sorted, so two results
 * compare on content and not on the order a builder happened to write its literal
 * in. Arrays keep their order — `toolUses` order IS a rule, not an accident.
 */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

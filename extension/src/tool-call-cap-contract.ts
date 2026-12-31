/** Shared vocabulary for the caller-supplied per-child tool-call bound. */
import type { PiJsonEvent, PiMessage } from "./pi-event-shapes.ts";

export const TOOL_CALL_CAP_ENV = "PI_ENSEMBLE_TOOL_CALL_CAP";

export function toolCallCapText(cap: number): string {
  return `You have reached your tool-call cap of ${cap}. Stop calling tools and send your final report now with everything you have found. Do not start new work.`;
}

/** Read a positive whole-number cap. Invalid values mean no child-side cap. */
export function parseToolCallCap(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function toolCallCapFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env[TOOL_CALL_CAP_ENV];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * A short answer that only says a report is coming is not a report. The
 * classifier deliberately requires the whole response to be one promise: a
 * response containing findings, a colon, or another sentence is left alone.
 */
export function isPromiseOnlyReport(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 240 || /[\r\n]/.test(trimmed)) return false;
  const normalized = trimmed.replaceAll("’", "'").replace(/\s+/g, " ");
  if (
    /[,;:]/.test(normalized) ||
    /\b(?:then|continue|keep going|after that|instead|start (?:more|new))\b/i.test(normalized)
  ) {
    return false;
  }
  return /^(?:(?:i(?:'ll|'m| will| am| am going to|'m going to)?|we(?:'ll|'re| will| are| are going to|'re going to)?|let's)\s+)?(?:(?:be|just|now|still|going to)\s+)*(?:writing|write|preparing|prepare|compiling|compile|finalizing|finalising|summarizing|summarising|gathering|gather|drafting|draft|working on|putting together|getting)\b[^.!?:]*\b(?:report|findings|summary|answer)\b[^.!?:]*[.!]?$/i.test(
    normalized,
  );
}

export interface AssistantResponse {
  text: string;
  hasToolCall: boolean;
}

function responseFromMessage(message: PiMessage | undefined): AssistantResponse | undefined {
  if (message?.role !== "assistant") return undefined;
  // A forced stop can leave the only substantive findings in its final
  // assistant message. Keep that text available for partial-report restoration.
  const content = Array.isArray(message.content) ? message.content : [];
  const text = content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("\n");
  return {
    text,
    hasToolCall: content.some((block) => block.type === "toolCall"),
  };
}

/** The assistant response shape shared by the cap and steer supervisors. */
export function assistantResponse(event: PiJsonEvent): AssistantResponse | undefined {
  if (event.type !== "message_end") return undefined;
  return responseFromMessage(event.message);
}

/** Read both the streaming and assembled Pi response shapes. */
export function assistantResponses(event: PiJsonEvent): AssistantResponse[] {
  if (event.type === "message_end") {
    const response = assistantResponse(event);
    return response ? [response] : [];
  }
  if (event.type !== "agent_end") return [];
  return (event.messages ?? []).flatMap((message) => {
    const response = responseFromMessage(message);
    return response ? [response] : [];
  });
}

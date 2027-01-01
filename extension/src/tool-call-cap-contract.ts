/** Shared vocabulary for the caller-supplied per-child tool-call bound. */

import type { PiJsonEvent, PiMessage } from "./pi-event-shapes.ts";

export const TOOL_CALL_CAP_ENV = "PI_ENSEMBLE_TOOL_CALL_CAP";
export const CHILD_TOOL_CALL_CAP_ENV = "PI_ENSEMBLE_CHILD_TOOL_CALL_CAP";

export function toolCallCapText(cap: number, graceTurns?: number): string {
  const grace =
    graceTurns === undefined
      ? ""
      : ` You will be stopped after ${graceTurns} further assistant turn(s) if you do not finish.`;
  return `You have reached your tool-call cap of ${cap}. Stop calling tools and send your partial report now with everything you have found. Do not start new work.${grace}`;
}

/** Read a positive whole-number cap. Invalid values mean no child-side cap. */
export function parseToolCallCap(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function toolCallCapFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env[CHILD_TOOL_CALL_CAP_ENV] ?? env[TOOL_CALL_CAP_ENV];
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * A short answer that only says a report is coming is not a report. The
 * classifier deliberately requires the whole response to be one promise:
 * findings, a second sentence, or follow-up work make it substantive.
 */
export function isPromiseOnlyReport(text: string): boolean {
  let value = text.trim().replaceAll("’", "'").replace(/\s+/g, " ");
  if (!value || value.length > 240 || /[\r\n]/.test(value)) return false;
  value = value.replace(/^(?:okay|ok|sure|certainly)[, ]+/i, "").trim();
  // A trailing colon is punctuation, not a second sentence. Any other
  // punctuation that could introduce findings or another instruction rejects.
  if (/[,;]/.test(value) || /[:.]/.test(value.slice(0, -1))) return false;
  value = value.replace(/[:.!?]+$/, "").trim();
  if (
    !value ||
    /\b(?:then|continue|keep going|after that|instead|start (?:more|new)|next|also|first)\b/i.test(
      value,
    )
  ) {
    return false;
  }
  const report = "(?:final )?(?:report|status|summary|answer|findings|response|update)";
  const object = `(?:(?:a|an|the|my|our)\\s+)?${report}`;
  const when = "(?:\\s+(?:now|shortly|soon|next))?(?:\\s+again)?";
  const subject =
    "(?:i(?:'ll|'m| will| am| am going to|'m going to)|we(?:'ll|'re| will| are| are going to|'re going to)|let's)";
  const verb =
    "(?:write|writing|send|sending|provide|providing|compile|compiling|summariz(?:e|ing)|summarising|summarizing|draft|drafting|get|getting|put together|wrap(?:ing)?(?:\\s+up)?|finish|finishing)";
  const pattern = new RegExp(
    `^${subject}\\s+(?:(?:going to|about to|just|be|still)\\s+)*${verb}(?:\\s+${object})?${when}$`,
    "i",
  );
  if (pattern.test(value)) return true;
  // A gerund fragment such as the incident's "writing the report now" is
  // also only a promise. Keep that narrow exception: an imperative such as
  // "write the report now" is a command, not an answer to the steer.
  const fragmentVerb =
    "(?:writing|sending|providing|compiling|summarizing|summarising|drafting|getting|finishing)";
  if (new RegExp(`^${fragmentVerb}\\s+${object}${when}$`, "i").test(value)) return true;
  return new RegExp(`^i(?:'ll| will) get back to you with\\s+${object}${when}$`, "i").test(value);
}

/** Whether a steer asks for a report rather than merely pacing the child. */
export function isReportDemandingSteer(text: string): boolean {
  return /\b(?:report|status|summary|findings|update|wrap[ -]up|finish|close out|final answer)\b/i.test(
    text,
  );
}

export interface AssistantResponse {
  text: string;
  hasToolCall: boolean;
  stopReason?: string;
}

function responseFromMessage(message: PiMessage | undefined): AssistantResponse | undefined {
  if (message?.role !== "assistant") return undefined;
  const content = Array.isArray(message.content) ? message.content : [];
  const text = content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("\n");
  return {
    text,
    hasToolCall: content.some((block) => block.type === "toolCall"),
    stopReason: message.stopReason,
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
    return response && response.stopReason !== "error" && response.stopReason !== "aborted"
      ? [response]
      : [];
  }
  if (event.type !== "agent_end") return [];
  return (event.messages ?? []).flatMap((message) => {
    const response = responseFromMessage(message);
    return response && response.stopReason !== "error" && response.stopReason !== "aborted"
      ? [response]
      : [];
  });
}

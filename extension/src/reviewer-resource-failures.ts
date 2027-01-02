/** Evidence that a reviewer's own bash command exhausted temp space or RAM. */

import type { PiJsonEvent, PiMessage } from "./pi-event-shapes.ts";
import { isReviewerRole } from "./review-bounds.ts";
import type { DispatchResult, ResourceExhaustion } from "./types.ts";

const TEMP_PATTERNS = [
  /no space left on device/i,
  /\bENOSPC\b/i,
  /\bEDQUOT\b/i,
  /temp dir out of space/i,
  /unknown system error -122/i,
  /disk quota exceeded/i,
  /\bquota exceeded\b/i,
];
const MEMORY_PATTERNS = [
  /out of memory/i,
  /\bOOM\b/i,
  /cannot allocate memory/i,
  /\bENOMEM\b/i,
  /memory exhausted/i,
  /memory allocation of \d+ bytes failed/i,
];
const KILL_PATTERNS = [
  /signal\s*:?\s*9\b/i,
  /\bSIGKILL\b/i,
  /exit(?:ed)?\s+(?:code\s+)?137\b/i,
  /\bKilled\b/i,
];

/** Merge evidence without losing either kind of exhaustion. */
export function mergeResourceExhaustion(
  ...values: Array<ResourceExhaustion | undefined>
): ResourceExhaustion | undefined {
  let temp = false;
  let memory = false;
  for (const value of values) {
    temp ||= value?.temp === true;
    memory ||= value?.memory === true;
  }
  return temp || memory ? { temp, memory } : undefined;
}

export function hasResourceExhaustion(value: ResourceExhaustion | undefined): boolean {
  return value?.temp === true || value?.memory === true;
}

/** Classify command output, not reviewer prose or a reviewed diff. */
export function resourceExhaustionFromText(
  text: string,
  includeKillSignals = true,
): ResourceExhaustion | undefined {
  const temp = TEMP_PATTERNS.some((pattern) => pattern.test(text));
  const memory =
    MEMORY_PATTERNS.some((pattern) => pattern.test(text)) ||
    (includeKillSignals && KILL_PATTERNS.some((pattern) => pattern.test(text)));
  return temp || memory ? { temp, memory } : undefined;
}

function textOf(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined || depth > 4) return "";
  if (Array.isArray(value)) return value.map((entry) => textOf(entry, depth + 1)).join("\n");
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts = ["text", "content", "error", "stderr", "stdout", "message", "result"]
      .map((key) => textOf(record[key], depth + 1))
      .filter((part) => part !== "");
    if (parts.length > 0) return parts.join("\n");
    try {
      const json = JSON.stringify(value);
      return typeof json === "string" ? json.slice(0, 64 * 1024) : "";
    } catch {
      return "";
    }
  }
  return String(value);
}

function bashFailure(
  toolName: string | undefined,
  isError: boolean | undefined,
  text: string,
  includeKillSignals: boolean,
): ResourceExhaustion | undefined {
  if (toolName !== "bash" || isError === false) return undefined;
  return resourceExhaustionFromText(text, includeKillSignals);
}

/** Read one Pi tool-result message. */
export function resourceExhaustionFromMessage(
  message: PiMessage,
  includeKillSignals = true,
): ResourceExhaustion | undefined {
  if (message === null || typeof message !== "object" || message.role !== "toolResult")
    return undefined;
  const content = Array.isArray(message.content) ? message.content : [];
  let found = bashFailure(
    message.toolName,
    message.isError,
    content.map((block) => block?.text ?? "").join("\n"),
    includeKillSignals,
  );
  const calls = Array.isArray(message.nestedCalls?.calls) ? message.nestedCalls.calls : [];
  for (const call of calls) {
    if (call && typeof call === "object" && call.name === "bash" && call.status === "error")
      found = mergeResourceExhaustion(
        found,
        resourceExhaustionFromText(textOf(call.error), includeKillSignals),
      );
  }
  return found;
}

/** Read a flat tool_execution_end event, including codemode's nested bash calls. */
export function resourceExhaustionFromEvent(
  event: PiJsonEvent,
  includeKillSignals = true,
): ResourceExhaustion | undefined {
  if (event === null || typeof event !== "object") return undefined;
  if (event.type === "tool_execution_end") {
    if (event.isError !== true) return undefined;
    return bashFailure(event.toolName, true, textOf(event.result), includeKillSignals);
  }
  const messages = Array.isArray(event.messages)
    ? event.messages
    : event.message !== null && typeof event.message === "object"
      ? [event.message]
      : [];
  let found: ResourceExhaustion | undefined;
  for (const message of messages) {
    if (message === null || typeof message !== "object") continue;
    found = mergeResourceExhaustion(
      found,
      resourceExhaustionFromMessage(message, includeKillSignals),
    );
  }
  return found;
}

/** Fold one raw child event into the dispatch's evidence. */
export function observeResourceExhaustion(
  event: PiJsonEvent,
  current?: ResourceExhaustion,
  includeKillSignals = true,
): ResourceExhaustion | undefined {
  return mergeResourceExhaustion(current, resourceExhaustionFromEvent(event, includeKillSignals));
}

/** Process-level evidence is usable only when no harness kill caused the exit. */
export function resourceExhaustionFromProcess(
  stderr: string,
  result: { ok: boolean; killCause?: string; exitCode: number | null },
  exitSignal?: NodeJS.Signals | null,
): ResourceExhaustion | undefined {
  if (result.ok || result.killCause !== undefined || result.exitCode === 0) return undefined;
  const fromText = resourceExhaustionFromText(stderr);
  // 128 + SIGKILL is the conventional status of an OOM killer without a
  // harness kill cause. Keep any more specific stderr evidence as well.
  return result.exitCode === 137 || exitSignal === "SIGKILL"
    ? mergeResourceExhaustion(fromText, { temp: false, memory: true })
    : fromText;
}

/** The evidence in an assembled agent_end replay. */
export function resourceExhaustionFromMessages(
  messages: PiMessage[],
): ResourceExhaustion | undefined {
  if (!Array.isArray(messages)) return undefined;
  let found: ResourceExhaustion | undefined;
  for (const message of messages)
    found = mergeResourceExhaustion(found, resourceExhaustionFromMessage(message));
  return found;
}

/** Per-spawn observer and finalizer; keeping the mutable state out of spawn.ts. */
export function createResourceExhaustionTracker(): {
  observe(event: PiJsonEvent): void;
  withCallback(callback?: (event: PiJsonEvent) => void): (event: PiJsonEvent) => void;
  apply(result: DispatchResult, stderr: string, exitSignal?: NodeJS.Signals | null): void;
} {
  let current: ResourceExhaustion | undefined;
  let currentWithoutKillSignals: ResourceExhaustion | undefined;
  const observe = (event: PiJsonEvent): void => {
    current = observeResourceExhaustion(event, current);
    currentWithoutKillSignals = observeResourceExhaustion(event, currentWithoutKillSignals, false);
  };
  return {
    observe,
    withCallback: (callback) => (event) => {
      observe(event);
      callback?.(event);
    },
    apply: (result, stderr, exitSignal) => {
      const harnessStopped =
        result.killCause !== undefined ||
        result.reviewStopReason !== undefined ||
        result.boundedPartial !== undefined;
      if (harnessStopped) {
        // A harness stop owns SIGKILL/137 attribution. Re-read the observed
        // events without kill-only patterns so genuine OOM/temp evidence survives.
        if (currentWithoutKillSignals === undefined) result.resourceExhaustion = undefined;
        else result.resourceExhaustion = currentWithoutKillSignals;
        return;
      }
      const exhausted = mergeResourceExhaustion(
        result.resourceExhaustion,
        current,
        resourceExhaustionFromProcess(stderr, result, exitSignal),
      );
      if (exhausted !== undefined) result.resourceExhaustion = exhausted;
    },
  };
}

/** Count reviews, not individual failed commands. */
export function resourceExhaustedReviewCount(
  rows: Array<{ resourceExhaustion?: ResourceExhaustion }>,
): number {
  return rows.filter((row) => hasResourceExhaustion(row.resourceExhaustion)).length;
}

/** The operator-facing sentence shared by round and PR renderers. */
export function resourceExhaustionSentence(count: number): string {
  return `${count} review${count === 1 ? "" : "s"} had a command fail because of insufficient temp-directory space or memory`;
}

/** Optional async-report suffix for an aggregated reviewer count. */
export function resourceExhaustionReportSuffix(count: number | undefined): string {
  return count === undefined || count <= 0
    ? ""
    : `\n\nResource exhaustion: ${resourceExhaustionSentence(count)}.`;
}

/** Resolve one reviewer result's count and render its async-report suffix. */
export function resourceExhaustionReportSuffixForResult(result: DispatchResult): string {
  const count =
    result.resourceExhaustedReviews ??
    (isReviewerRole(result.role) && hasResourceExhaustion(result.resourceExhaustion)
      ? 1
      : undefined);
  return resourceExhaustionReportSuffix(count);
}

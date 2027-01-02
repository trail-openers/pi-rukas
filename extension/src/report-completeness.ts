/** Shared completion-shape predicates for dispatch reports and required-output checks. */

/** #546 — mid-stream truncation of a long dispatch. */
export const TRUNCATION_TURN_THRESHOLD = 80;

// A completion marker must be a real top-level line, not prose in a gate table,
// a required section, or a fenced example. Level-one headings start a new
// top-level report; level-two-and-deeper headings are section content.
const COMPLETION_MARKER_RE = /^\s*(?:task complete\b|status\s*:|all tests pass\b|offline gate\b)/i;

interface Fence {
  char: "`" | "~";
  length: number;
}

function fenceOpening(line: string): Fence | undefined {
  const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
  if (marker === undefined) return undefined;
  return { char: marker[0] as "`" | "~", length: marker.length };
}

function fenceClosing(line: string, fence: Fence): boolean {
  const marker = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
  return marker !== undefined && marker[0] === fence.char && marker.length >= fence.length;
}

/**
 * True when the final text contains a top-level completion marker. Markers in
 * required sections or code fences are not a completion summary.
 */
export function looksLikeCompletion(text: string): boolean {
  if (!text || !text.trim()) return false;
  let fence: Fence | undefined;
  let section = false;
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (fence !== undefined) {
      if (fenceClosing(line, fence)) fence = undefined;
      continue;
    }
    const opening = fenceOpening(line);
    if (opening !== undefined) {
      fence = opening;
      continue;
    }
    const heading = /^(#{1,6})[ \t]+/.exec(line);
    if (heading !== null) {
      section = (heading[1]?.length ?? 1) >= 2;
      continue;
    }
    if (!section && COMPLETION_MARKER_RE.test(line)) return true;
  }
  return false;
}

/** Whether the process itself ended in an explicit cut, independently of prose. */
export function isExplicitReportCut(
  result: Pick<
    import("./types.ts").DispatchResult,
    "stopReason" | "killCause" | "errorStop" | "exitCode"
  >,
): boolean {
  const stop = result.stopReason;
  return (
    (stop !== undefined && stop !== "stop" && stop !== "end_turn") ||
    result.killCause !== undefined ||
    result.errorStop !== undefined ||
    (result.exitCode !== undefined && result.exitCode !== null && result.exitCode !== 0)
  );
}

/** True for a long run whose final text has no completion-shaped summary. */
export function isTruncatedNarration(text: string, turns: number): boolean {
  if (turns <= TRUNCATION_TURN_THRESHOLD) return false;
  return !looksLikeCompletion(text);
}

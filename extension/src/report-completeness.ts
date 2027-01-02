/** Shared completion-shape predicates for dispatch reports and required outputs. */
import { scanReportMarkdown } from "./report-markdown.ts";

export const TRUNCATION_TURN_THRESHOLD = 80;
export const REQUIRED_OUTPUT_SUMMARY = "Task complete: required outputs delivered.";

/**
 * #546 — mid-stream truncation of a long dispatch.
 *
 * Three subagents died mid-stream during the #543/#544 session (a 95-min
 * silent reviewer, a 159-turn fix developer, a 231-turn lens-mediums fix
 * developer). Each ended exit 0 whose final assistant text was a
 * tool-narration line — "Now editing the file…" — so the report read like
 * partial success and recovery cost a full re-dispatch until a human
 * noticed. The three deaths are the calibration: every healthy short run
 * ends with a structured summary (output-standards.md: "Task complete" /
 * "Status:" line), so a narration-shaped tail on a long run is the tell.
 * The heuristic is intentionally conservative: a false positive costs one
 * "verify on disk" line, a false negative reproduces the failure.
 */

// The completion shapes a healthy subagent's final text contains
// (output-standards.md § Subagent Output Contract): a "Task complete" status
// line, a "Status:" line, or an explicit test-gate verdict. Matched on the
// whole text because a structured report can carry the completion line
// several lines above its trailing sections.
const COMPLETION_MARKER_RE = /task complete|\bstatus:|all tests pass|offline gate/i;
const REQUIRED_COMPLETION_MARKER_RE =
  /^(?:task complete\b|status\s*:|all tests pass(?:ed)?\b|offline gate\b)/i;
const REPORT_FAILURE_WORDS =
  /\b(?:fail|failed|failure|error|aborted|timeout|incomplete|missing|empty|refused|red)\b|not\s+(?:complete|completed|delivered|verified|green)/iu;

/**
 * True when the final text contains a completion marker. Matched on the
 * whole text (not just the last line) because a structured report can end
 * with a trailing "Key findings:" or similar after the "Task complete" line.
 */
export function looksLikeCompletion(text: string): boolean {
  if (!text || !text.trim()) return false;
  // Scan every line. A healthy subagent's final text contains a
  // completion-shaped line ("Task complete" / "Status:" / "All tests pass" /
  // "Offline gate"). A truncated run's final text is a tool-narration line
  // with no completion marker anywhere.
  return COMPLETION_MARKER_RE.test(text);
}

/** Whether a visible status/summary line explicitly says delivery failed. */
function explicitFailureLine(marker: string): boolean {
  if (!/^(?:status\s*:|task complete\b|required outputs\s*:|offline gate\s*:)/iu.test(marker))
    return false;
  return REPORT_FAILURE_WORDS.test(marker);
}

/** Explicit unsuccessful status is distinct from a report with no summary. */
export function hasExplicitRequiredOutputFailure(text: string): boolean {
  return scanReportMarkdown(text).some(
    (line) => line.visible !== "" && explicitFailureLine(line.visible.trim()),
  );
}

/**
 * A required-output completion marker must be visible Markdown, not prose in a
 * table, section, fence, quote, HTML block or indented code block. The fixed
 * trailing summary and the established positive status shapes are accepted
 * after sections; explicit failure/missing statements can never count as
 * completion, regardless of word order.
 */
export function looksLikeRequiredOutputCompletion(text: string): boolean {
  if (!text || !text.trim()) return false;
  let complete = false;
  for (const line of scanReportMarkdown(text)) {
    if (line.visible === "" || /^\s/u.test(line.visible)) continue;
    const marker = line.visible.trim();
    if (marker === "") continue;
    if (explicitFailureLine(marker)) return false;
    if (
      marker === REQUIRED_OUTPUT_SUMMARY ||
      /^task complete\s*:\s*required outputs delivered\.?$/iu.test(marker) ||
      REQUIRED_COMPLETION_MARKER_RE.test(marker)
    )
      complete = true;
  }
  return complete;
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
    result.exitCode === null ||
    (result.exitCode !== undefined && result.exitCode !== 0)
  );
}

export function hasProcessExitFailure(
  result: Pick<import("./types.ts").DispatchResult, "exitCode">,
): boolean {
  return result.exitCode !== undefined && result.exitCode !== 0;
}

/**
 * True when a run that ended without an explicit kill/provider failure looks
 * truncated mid-narration: more than {@link TRUNCATION_TURN_THRESHOLD} turns
 * and a final line that is not completion-shaped. The caller owns conditions
 * (a) and (b) — no killCause, no errorStop — this predicate is (b)+(c).
 */
export function isTruncatedNarration(text: string, turns: number): boolean {
  if (turns <= TRUNCATION_TURN_THRESHOLD) return false;
  return !looksLikeCompletion(text);
}

/**
 * The tag a truncated long run earns. Suggests the resume-from-disk pattern
 * the three #546 recoveries proved: survey git status/log in the target
 * worktree, classify done/missing/broken, and resume with the full contract
 * — not a blind re-run, which discards the on-disk work.
 */
export function truncationBadge(result: import("./types.ts").DispatchResult): string {
  return ` — POSSIBLY-TRUNCATED: final text is a tool-narration line at ${result.usage?.turns ?? 0} turns with no completion summary. Verify on-disk state (git status/log in the target worktree) before re-dispatching: survey disk, classify done/missing/broken, resume with the full contract rather than a blind re-run.`;
}

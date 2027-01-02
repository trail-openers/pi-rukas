/** Shared completion-shape predicates for dispatch reports and required outputs. */
import { scanReportMarkdown } from "./report-markdown.ts";

export const TRUNCATION_TURN_THRESHOLD = 80;
export const REQUIRED_OUTPUT_SUMMARY = "Task complete: required outputs delivered.";

const COMPLETION_MARKER_RE = /task complete|\bstatus:|all tests pass|offline gate/i;
const REQUIRED_COMPLETION_MARKER_RE =
  /^(?:task complete\b|status\s*:|all tests pass(?:ed)?\b|offline gate\b)/i;

/** The established whole-report completion detector used by truncation reporting. */
export function looksLikeCompletion(text: string): boolean {
  if (!text || !text.trim()) return false;
  return COMPLETION_MARKER_RE.test(text);
}

/**
 * A required-output completion marker must be visible Markdown, not prose in a
 * table, section, fence, quote, HTML block or indented code block. The fixed
 * trailing summary is accepted after sections; other positive markers retain
 * the established top-level report shape, while explicit failure/missing
 * statements can never count as completion.
 */
export function looksLikeRequiredOutputCompletion(text: string): boolean {
  if (!text || !text.trim()) return false;
  let section = false;
  let complete = false;
  let failed = false;
  for (const line of scanReportMarkdown(text)) {
    if (line.heading !== undefined) {
      section = line.heading.level >= 2;
      continue;
    }
    if (/^\s/u.test(line.visible)) continue;
    const marker = line.visible.trimEnd();
    if (marker === "") continue;
    if (
      /required outputs\s+(?:missing|empty|not verified|not delivered|not completed|incomplete)/iu.test(
        marker,
      ) ||
      /^(?:status\s*:|task complete\b).*(?:failed|failure|error|aborted|timeout|incomplete|not delivered|not completed|not verified|refused)/iu.test(
        marker,
      )
    )
      failed = true;
    if (
      marker === REQUIRED_OUTPUT_SUMMARY ||
      /^task complete\s*:\s*required outputs delivered\.?$/iu.test(marker)
    ) {
      complete = true;
      continue;
    }
    if (!REQUIRED_COMPLETION_MARKER_RE.test(marker)) continue;
    if (!section) complete = true;
  }
  return complete && !failed;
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

/** True for a long run whose final text has no completion-shaped summary. */
export function isTruncatedNarration(text: string, turns: number): boolean {
  if (turns <= TRUNCATION_TURN_THRESHOLD) return false;
  return !looksLikeCompletion(text);
}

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
/** The tag a truncated long run earns. Suggests the resume-from-disk pattern
 * the three #546 recoveries proved: survey git status/log in the target
 * worktree, classify done/missing/broken, and resume with the full contract
 * — not a blind re-run, which discards the on-disk work.
 */
export function truncationBadge(result: import("./types.ts").DispatchResult): string {
  return ` — POSSIBLY-TRUNCATED: final text is a tool-narration line at ${result.usage?.turns ?? 0} turns with no completion summary. Verify on-disk state (git status/log in the target worktree) before re-dispatching: survey disk, classify done/missing/broken, resume with the full contract rather than a blind re-run.`;
}

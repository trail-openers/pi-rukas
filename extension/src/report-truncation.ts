/**
 * The conservative mid-stream truncation reading shared by dispatch reports and
 * required-output enforcement. Kept beside the report code so the required-output
 * reader does not import the report renderer (and create a cycle).
 */

export const TRUNCATION_TURN_THRESHOLD = 80;

// The completion shapes a healthy subagent's final text contains
// (output-standards.md § Subagent Output Contract): a "Task complete" status
// line, a "Status:" line, or an explicit test-gate verdict. Matched on the
// whole text because a structured report can carry the completion line
// several lines above its trailing sections.
const COMPLETION_MARKER_RE = /task complete|\bstatus:|all tests pass|offline gate/i;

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

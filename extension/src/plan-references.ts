/** Reference fallback rendering for the drafted spec. */
import type { AngleFindings } from "./plan-findings.ts";

// #633 SIMPLICITY-lens note: the references fallback (REF_RE prose file-path
// scan) SURVIVES where the sub-issue prose fallback does not: a file-path regex
// is narrow and high-precision. Structured reference items take precedence; the
// scan fires only when an angle made zero reference calls.
const REF_RE = /\b[\w./-]+\.(?:ts|tsx|js|rs|go|py|md)\b/g;

/**
 * #638 deliverable 3 (task-b): the REF_RE prose fallback renders as a TO-BE
 * CREATED suggestion, never as confirmed existing code. The old suffix
 * ("existing pattern or affected surface; verify before editing") labelled a
 * path the angle merely named in prose as real code — on a repo where the
 * code does not exist yet, an honest angle returns zero structured references,
 * so the fallback is the DEFAULT path there and the fabricated label shipped.
 */
export const PROSE_REF_SUFFIX =
  "suggested path from the angle's prose — NOT confirmed to exist; verify with mcp__codebase_memory__search_code before treating it as an existing file, or create it";

/** Render path tokens from the findings admitted for the prose fallback. */
export function proseReferenceLines(findings: AngleFindings[]): string[] {
  const proseRefs = [...new Set(findings.flatMap((x) => x.text.match(REF_RE) ?? []))].slice(0, 8);
  return proseRefs.map((r) => `${r} — ${PROSE_REF_SUFFIX}`);
}

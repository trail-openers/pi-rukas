/**
 * lean-direct-proof-review-normalise — the narrow formatting repair in front of the proof reply's
 * strict grammar, and the lines that state a finding without writing one.
 *
 * pi-ab-bench c56-c58: 11 of 27 saved reviews were lost to formatting alone (8 `Findings` headings,
 * a lower-case severity, a bold-wrapped set, a missing done line). The repair is closed: bold around
 * a WHOLE finding line, the case of a KNOWN severity, and ONE plural `Findings` heading over
 * findings the grammar reads. Everything else stays as written, so it stays unreadable and goes to
 * the one re-ask.
 *
 * The invariant: a finding the grammar cannot read must never turn into a clean review. A repaired
 * line is used only when the strict grammar then reads it, and a heading is skipped only beside at
 * least one such finding. `statesFinding` closes the hole the strict reader had: a severity-led,
 * severity-labelled or `Defect N (SEVERITY)` line is no finding line, and a reply of such lines alone read as clean.
 */
import { neutraliseEvidence } from "./comment-evidence.ts";

/** What the repair did to a reply, and the heading it skipped, as written. */
export interface ProofNormalised {
  kinds: ("bold" | "case" | "heading")[];
  skipped: string[];
}

const SEVERITY = "(?:critical|high|medium|low)(?![a-z0-9])";
const HAS_SEVERITY = new RegExp(`(?<![a-z0-9])${SEVERITY}`, "i");
/** Opens with a severity, after any bullet, number, emphasis or table bar. */
const SEVERITY_LED = new RegExp(`^[\\W\\d_]*${SEVERITY}`, "i");
/** Carries a severity as a label: `(HIGH)`, `[high]`, `Severity: HIGH`. */
const SEVERITY_TAG = new RegExp(`[([]\\s*${SEVERITY}\\s*[)\\]]|severity[\\W_]*${SEVERITY}`, "i");
/** `Defect 1 (HIGH severity)`, `Issue #2 - HIGH`, `Bug: HIGH`. */
const DEFECT_LED = new RegExp(`^[\\W\\d_]*(?:defect|issue|bug)s?(?![a-z])[^a-z]*${SEVERITY}`, "i");

/** A line that states a finding in prose, outside the grammar. */
export const statesFinding = (line: string): boolean =>
  SEVERITY_LED.test(line) || SEVERITY_TAG.test(line) || DEFECT_LED.test(line);

/** `**X**` around the whole line with no other emphasis in reach, else the line itself. */
function unbold(line: string): string {
  const inner = /^\*\*([^*].*)\*\*$/.exec(line)?.[1]?.trim();
  return inner === undefined || inner.includes("**") || inner.endsWith("*") ? line : inner;
}

const upperSeverity = (line: string): string =>
  line.replace(/^FINDING: (?:critical|high|medium|low)(?= \|)/i, (m) =>
    m.startsWith("FINDING: ") ? m.toUpperCase() : m,
  );

/**
 * The one skippable heading: `Findings`, `Findings:`, `Findings (...):` or `Findings, ...:`, the last
 * two closed by the colon or the bold. Nothing may follow an inner colon (`Findings (n): x leaks:`),
 * and a pipe or a severity word makes it a possible finding.
 */
function isHeading(line: string): boolean {
  const text = unbold(line);
  if (text.includes("|") || HAS_SEVERITY.test(text)) return false;
  if (/^Findings:?$/.test(text)) return true;
  const closed = text.endsWith(":") || text !== line;
  return closed && /^Findings(?:\s*\((?:(?!\)\s*:).)*\)|,[^:]+):?$/.test(text);
}

/** A list item, a heading or a table row: one thing the prose around the findings may be stating. */
const ITEM = /^(?:#+\s|\||[-*+•–—]\s|(?:\*\*)?\(?(?:\d+|[a-z])[.)](?:\s|\*))/i;

/**
 * Whether the prose could hold a finding the grammar lines do not: more stated findings in the whole
 * reply, or more items under the heading, than findings read. With no item, each paragraph is one.
 */
function proseExceeds(
  lines: readonly string[],
  at: number,
  reads: (line: string) => boolean,
  done: string,
): boolean {
  const prose = (l: string): boolean => l !== "" && l !== done && !reads(l);
  const valid = lines.filter(reads).length;
  if (lines.filter((l) => prose(l) && statesFinding(l)).length > valid) return true;
  const under = lines.slice(at + 1);
  const items = under.filter((l) => prose(l) && ITEM.test(l)).length;
  const paragraphs = under.filter((l, i) => prose(l) && !prose(under[i - 1] ?? "")).length;
  return (items > 0 ? items : paragraphs) > valid;
}

/**
 * A reply's trimmed lines with the closed set of repairs applied. `reads` is the strict grammar and
 * `done` the done line, which is never repaired. `normalised` is absent when nothing was.
 */
export function normaliseProofLines(
  raw: readonly string[],
  reads: (line: string) => boolean,
  done: string,
): { lines: string[]; normalised?: ProofNormalised } {
  const kinds = new Set<string>();
  const lines = raw.map((line) => {
    const plain = unbold(line);
    const fixed = upperSeverity(plain);
    if (fixed === line || !reads(fixed)) return line;
    if (plain !== line) kinds.add("bold");
    if (fixed !== plain) kinds.add("case");
    return fixed;
  });
  const skipped: string[] = [];
  const at = lines.findIndex(isHeading);
  const one = at >= 0 && lines.filter(isHeading).length === 1;
  // Before the first finding: a heading after them may open a section the grammar lines do not cover.
  if (one && at < lines.findIndex(reads) && !proseExceeds(lines, at, reads, done)) {
    kinds.add("heading");
    skipped.push(...lines.splice(at, 1));
  }
  if (kinds.size === 0) return { lines };
  const order = ["bold", "case", "heading"] as const;
  return { lines, normalised: { kinds: order.filter((k) => kinds.has(k)), skipped } };
}

/** What the review's reason says of every reply it normalised: the token, and the skipped text. */
export function normalisedNote(notes: readonly (ProofNormalised | undefined)[]): {
  token: string;
  skipped: string;
} {
  const all = notes.filter((n) => n !== undefined);
  const kinds = [...new Set(all.flatMap((n) => n.kinds))].sort();
  const skipped = all.flatMap((n) => n.skipped).map(neutraliseEvidence);
  return {
    token: kinds.length === 0 ? "" : ` normalised=${kinds.join(",")}`,
    skipped: skipped.length === 0 ? "" : `; SKIPPED: ${skipped.join(" / ")}`,
  };
}

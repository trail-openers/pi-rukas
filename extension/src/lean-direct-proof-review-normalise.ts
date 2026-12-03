/**
 * lean-direct-proof-review-normalise — the narrow formatting repair in front of the proof reply's
 * strict grammar, and the closed set of prose shapes that state a finding without writing one.
 *
 * pi-ab-bench c56-c58: 11 of 30 reviews were lost to formatting alone (8 `Findings` headings, a
 * lower-case severity, a bold-wrapped set, a missing done line); 27 of the 30 left a session, and
 * those 27 are what the offline replay reads. The repair is closed: bold around a WHOLE finding
 * line, the case of a KNOWN severity, and ONE plural `Findings` heading with nothing but findings the
 * grammar reads under it. Everything else stays as written, so a finding-shaped line stays
 * unreadable and goes to the one re-ask.
 *
 * A repaired line is used only when the strict grammar then reads it, and a heading is skipped only
 * over at least one such finding, so no repair turns a reply clean. `statesFinding` makes a reply
 * with no finding in grammar unreadable when a line has one of the SHAPES below. It reads shapes, not
 * meaning: a defect told in plain prose ("I found one high severity defect") is not seen, as before.
 */
import { neutraliseEvidence } from "./comment-evidence.ts";

/** What the repair did to a reply, and the heading it skipped, as written. */
export interface ProofNormalised {
  kinds: ("bold" | "case" | "heading")[];
  skipped: string[];
}

/** Each word in the three casings prose uses; the patterns are case-sensitive. */
const cased = (...words: string[]): string =>
  words.flatMap((w) => [w, w[0]?.toUpperCase() + w.slice(1), w.toUpperCase()]).join("|");

const LEVELS = ["critical", "high", "medium", "low"];
const END = "(?![A-Za-z0-9]|-[A-Za-z0-9])";
const UPPER = `(?:CRITICAL|HIGH|MEDIUM|LOW)${END}`;
const LEVEL = `(?:${cased(...LEVELS, "blocker")}|P[0-4])`;
const KIND = `(?:${cased("defect", "issue", "bug", "problem")})`;
/** What makes a leading severity a label and not a word of a sentence: a colon, a table bar, a spaced
 *  dash, closing emphasis or bracket, or the end of the line. `Low risk` and `High-level` have none. */
const LABEL = "(?:[*_`\\])]*\\s*(?:[:|]|[—–]|$)|[*_`\\])]*\\s+-+\\s|[*_`\\])]+(?:\\s|$))";
/** `HIGH:`, `1. **High** -`, `[HIGH] x`, `| HIGH |`, `HIGH/CRITICAL:`, `High-severity defect 2:`,
 *  `P0:`, `BLOCKER:`, `Defect 1 - High:`. */
const LED = new RegExp(
  `^[\\W\\d_]*(?:${KIND}s?(?![A-Za-z])[\\W\\d_]*)?${LEVEL}(?:\\s*/\\s*${LEVEL})*(?:[ -](?:${cased("severity", "priority")}))?(?: (?:${KIND}|${cased("finding")})s?)?(?: #?\\d+)?${LABEL}`,
);
/** `Defect 1 (High, reproduced): x`, `Problem 2 [medium]`, `Bug 3 HIGH, x`. */
const KIND_LED = new RegExp(
  `^[\\W\\d_]*${KIND}s?(?![A-Za-z])[\\W\\d_]*(?:${UPPER}|(?<=[([])${LEVEL}${END})`,
);
/** A label anywhere in the line: `(HIGH)`, `[HIGH severity]`, `Severity: high`. */
const TAG = new RegExp(
  `[([]${UPPER}(?:[ -](?:${cased("severity", "priority")}))?[)\\]]|(?:${cased("severity")})[*_]*\\s*[:=|][*_\\s]*${LEVEL}${END}`,
);
/** Decided: a leading severity whose WHOLE value is none, 0 or n/a (`HIGH: none`) truthfully states
 *  that there is no finding. One more word (`HIGH: none of the inputs ...`) and it states one. */
const NONE = /^[\W_]*(?:none|0|n\/a)[\W_]*$/i;

/** Whether a line has one of the shapes above that state a finding outside the grammar. */
export function statesFinding(line: string): boolean {
  const led = LED.exec(line);
  if (led !== null && NONE.test(line.slice(led[0].length))) return false;
  return led !== null || KIND_LED.test(line) || TAG.test(line);
}

const HAS_SEVERITY = new RegExp(`(?<![A-Za-z0-9])(?:${LEVELS.join("|")})(?![a-z0-9])`, "i");
/** Beside a heading the bar is lower: any capital severity, or any severity before a colon. */
const MARKED = new RegExp(
  `(?<![A-Za-z0-9])(?:(?:CRITICAL|HIGH|MEDIUM|LOW)(?![A-Za-z0-9])|${LEVEL}[*_]*\\s*:)`,
);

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

/**
 * Whether the heading at `at` covers grammar findings and nothing else: under it, to the end of the
 * reply, only blank lines, finding lines and the done line; above it, no severity-marked line (a finding line is one). No
 * count is taken: prose that may restate a finding may as well state another one.
 */
function coversOnlyFindings(
  lines: readonly string[],
  at: number,
  reads: (line: string) => boolean,
  done: string,
): boolean {
  const under = lines.slice(at + 1);
  return (
    under.some(reads) &&
    under.every((l) => l === "" || l === done || reads(l)) &&
    !lines.slice(0, at).some((l) => MARKED.test(l) || statesFinding(l))
  );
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
  if (at >= 0 && coversOnlyFindings(lines, at, reads, done)) {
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

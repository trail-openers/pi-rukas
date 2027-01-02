/**
 * lean-direct-proof-review-normalise — the narrow formatting repair in front of the proof reply's
 * strict grammar, and the closed set of prose shapes that state a finding without writing one.
 *
 * bench c56-c58: 11 of 30 reviews were lost to formatting alone (8 `Findings` headings, a
 * lower-case severity, a bold-wrapped set, a missing done line); 27 of the 30 left a session, and
 * those 27 are what the offline replay reads. The repair is closed: bold around a WHOLE finding
 * line, the case of a KNOWN severity, and ONE plural `Findings` heading with nothing but findings the
 * grammar reads under it. Everything else stays as written, so a finding-shaped line stays
 * unreadable and goes to the one re-ask.
 *
 * A repaired line is used only when the strict grammar then reads it, and a heading is skipped only
 * over at least one such finding, or over an exact "none" with no finding in grammar.
 * `statesFinding` makes a reply unreadable when a line has one of the SHAPES below, beside a grammar
 * finding too, unless the line restates one exactly (`unmatchedStatements`). It reads shapes, not
 * meaning: an unlabelled `Regression: x` or "this change drops data" is not seen.
 */
import { neutraliseEvidence } from "./comment-evidence.ts";
import {
  deniesFindingKeywordLine,
  deniesFindingValue,
  isDenialLine,
} from "./lean-direct-proof-denial.ts";

/** What the repair did to a reply, and the lines it skipped, as written. */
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
const LEVEL = `(?:${cased(...LEVELS, "blocker")}|P[0-4]|(?:Sev|SEV)[- ]?[0-4])`;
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
/** A label anywhere in the line: `(HIGH)`, `[HIGH severity]`, `Severity: high`, `Also, HIGH: x`. */
const TAG = new RegExp(
  `[([]${UPPER}(?:[ -](?:${cased("severity", "priority")}))?[)\\]]|(?:${cased("severity")})[*_]*\\s*[:=|][*_\\s]*${LEVEL}${END}|\\s${UPPER}[*_]*:`,
);
/** `Major defect: x`, `Severe bug 2 - x`, `Regression 1: x`. Unnumbered `Regression:` heads ordinary
 *  prose ("Regression: the suite passes"), so it is not read. */
const GRADED = new RegExp(
  `^[\\W\\d_]*(?:(?:${cased("major", "minor", "severe", "serious")}) ${KIND}s?(?: #?\\d+)?|(?:${cased("regression", "defect")}) #?\\d+)${LABEL}`,
);
const COUNT = "(?:an?|one|two|three|four|five|six|[1-9]\\d*)";
/** `I found one high severity defect`, `One finding, which I could not turn into a check`. */
const TOLD = new RegExp(
  `\\bI found ${COUNT} (?:critical|high|medium|low)(?:[ -](?:severity|priority))? (?:defect|issue|bug|problem|finding|regression)s?\\b|^[\\W_]*${COUNT} findings?,? (?:which|that|I) (?:I )?(?:could not|couldn't|cannot|can't) (?:be )?(?:turn|prove|check|write|reproduce)`,
  "i",
);

/** The whole of a value that denies a finding: none, 0, n/a, nothing (to report), no defects found. */
const NIL =
  "(?:none(?: found)?|0|n/a|nothing(?: found| to report)?|no (?:findings?|defects?|issues?|bugs?|problems?)(?: found| to report)?)";
const NONE = new RegExp(`^[\\W_]*${NIL}[\\W_]*$`, "i");
const TALLY = new RegExp(
  `^[\\W_]*${NIL}(?:[\\s,;.|]+(?:${LEVELS.join("|")})[*_]*:[*_\\s]*${NIL})*[\\W_]*$`,
  "i",
);
/** One plain clause from its first word to its last: no comma, colon or subordinate to hide in. */
const FOUND_NOTHING =
  /^[-*\s]*I (?:checked|read|reviewed|ran|tested|inspected) (?:(?!\b(?:which|that|but|because|where|is|are|was|were)\b)[^.,;:!?])* and found (?:nothing|no (?:findings?|defects?|issues?|bugs?|problems?))\.?$/i;

/** Whether a line opens (after a bullet, a list number or emphasis) with the finding keyword. */
const LOOKS_LIKE_FINDING = /^\W*(?:\d+[.)]\s*(?:\*+\s*)?)?(?:critical\s+)?findings?\b/i;
/** A markdown table row that names a finding — shaped like one, however it is dressed. */
const FINDING_TABLE_ROW = /^\s*\|.*finding/i;
/** `Issue #7 (high priority) is delivered correctly.`: the issue under review, and nothing else. */
const ISSUE_DONE = new RegExp(
  `^[-*\\s]*Issue #?\\d+ [([]${LEVEL} priority[)\\]] is (?:delivered|done|fixed|implemented|resolved)(?: (?:correctly|fully|as asked))?\\.?$`,
);

/**
 * Whether a line has one of the shapes above that state a finding outside the grammar. A denial
 * counts when it is the WHOLE value (`HIGH: none`, `CRITICAL: none, HIGH: 0`), or the whole value with
 * nothing after the sentinel but the reviewer's own commentary on its review (`FINDING: none - no
 * defect provable`): one word that asserts behaviour (`HIGH: none of the inputs ...`) and the line
 * states a finding.
 */
export function statesFinding(line: string): boolean {
  // A keyword that ends the line carries no value of its own, so it matches nothing below: `Findings:`
  // and `**Findings` are headings, and what a heading states is whatever stands under it. A keyword
  // whose value is a bare severity (`Findings: HIGH`) names no check to run, so the shape rules below
  // still hold it: only a value that DENIES clears the line.
  if (LOOKS_LIKE_FINDING.test(line)) {
    const value = KEYWORD_VALUE.exec(line)?.[1];
    if (value !== undefined && deniesFindingKeywordLine(line)) return false;
  }
  const led = LED.exec(line) ?? GRADED.exec(line);
  if (led !== null) {
    const value = line.slice(led[0].length);
    // A severity label denies on a value that says something: a tally of one denial per severity
    // (`CRITICAL: none, HIGH: 0`), the whole-value sentinel (`HIGH: none`, `P0: n/a`, `Low: nothing to
    // report.`), or the sentinel with the reviewer's commentary after it (`HIGH: none - no defect
    // provable`). A value that asserts behaviour (`HIGH: none - the parser drops x`, `HIGH: x`) states a
    // finding, and so does a line whose label carries NO value at all (`### HIGH`, `HIGH`): nothing names
    // a check, so the line is held for the reviewer to complete rather than read as a denial.
    if (value === "") return true;
    if (TALLY.test(value) || deniesFindingValue(value)) return false;
  }
  if (FOUND_NOTHING.test(line) || ISSUE_DONE.test(line)) return false;
  return led !== null || [KIND_LED, TAG, TOLD].some((shape) => shape.test(line));
}

/** Text compared as a claim: no emphasis or backticks, one space, no closing full stop. */
const plain = (text: string): string =>
  text.replace(/[*`]/g, "").replace(/\s+/g, " ").trim().replace(/[.|]$/, "").trim();
const RESTATED = new RegExp(
  `^[^A-Za-z]*(?:${KIND}[^A-Za-z]*)?(critical|high|medium|low)[)\\]]?\\s*(?:[:|—–]|-\\s)?\\s*(.*)$`,
  "i",
);

/**
 * The lines that state a finding no grammar finding holds. A line is held only by an exact
 * restatement: the same severity, and nothing after it but the finding's own claim.
 */
export function unmatchedStatements(
  lines: readonly string[],
  findings: readonly { severity: string; claim: string }[],
): string[] {
  // Index the exact restatement rule once; a stopped reviewer can leave a long reply.
  const restated = new Set(findings.map((f) => JSON.stringify([f.severity, plain(f.claim)])));
  return lines.filter((line) => {
    if (!statesFinding(line)) return false;
    const m = RESTATED.exec(plain(line));
    const key = m === null ? "" : JSON.stringify([m[1]?.toUpperCase() ?? "", plain(m[2] ?? "")]);
    return !restated.has(key);
  });
}

/** The severity a stated line names first, or `LOW` for a shape that names none of the four. */
export const statedSeverity = (line: string): string =>
  (HAS_SEVERITY.exec(line)?.[0] ?? "LOW").toUpperCase();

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

/** Whether a would-be denial is one once the closed repairs are applied: bold and case come off a line
 *  before it is judged, so `**FINDING:** none` is a denial only with the bold around it gone. */
const deniedLine = (line: string): boolean =>
  isDenialLine(line) || isDenialLine(upperSeverity(unbold(line)));

/** The lines a reply may skip as denials. A denial counts only while it is the reply's ONLY line that
 *  looks like a finding at all — grammar-valid, unreadable, or another sentinel: beside any of them the
 *  sentinel keeps its own finding-shape and the reply stays unreadable, so it can never launder a dropped
 *  finding into a clean review. The strict parser and the evidence counter share this one function, which
 *  is the fixed point the re-ask's `heldTo` is judged against. */
export function denialExemption(lines: readonly string[]): ReadonlySet<string> {
  const denials = lines.filter(deniedLine);
  if (denials.length !== 1) return new Set();
  const denial = denials[0] as string;
  const looksFinding = (l: string): boolean =>
    l !== denial && (LOOKS_LIKE_FINDING.test(l) || FINDING_TABLE_ROW.test(l) || statesFinding(l));
  return lines.some(looksFinding) ? new Set() : new Set([denial]);
}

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
 * A line that is SHAPED like a finding, however it is dressed: one that opens (after a bullet, a list
 * number or markdown emphasis) with "finding"/"findings", optionally after "critical" — `FINDING 1:`,
 * `Finding #1:`, `FINDINGS:`, `FINDING -`, `CRITICAL FINDING |` — or a markdown table row that names
 * one. Such a line must then match the grammar exactly. Prose that mentions a finding mid-sentence
 * is not shaped like one and stays readable. No two neighbouring repeats can match the same text,
 * so a long line is read in linear time.
 */
export function proofLineShaped(line: string): boolean {
  return LOOKS_LIKE_FINDING.test(line) || FINDING_TABLE_ROW.test(line);
}

/** The largest reviewer-controlled reply fragment the bound-end reader may parse. */
export const PROOF_SALVAGE_MAX = 32 * 1024;

/** Iterate lines without allocating an array for the whole reply. */
function* replyLines(text: string): Generator<string> {
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i !== text.length && text[i] !== "\n") continue;
    yield text.slice(start, i);
    start = i + 1;
  }
}

/** Keep finding evidence and its headings/denials, not unrelated reviewer prose. The whole reply
 * is scanned so a finding between the old head and tail windows is not lost. Retention is bounded
 * independently of the input: an early half and a finding-shaped-first rolling tail preserve both
 * ends without retaining unrelated prose or an unbounded array of reviewer lines. An over-long
 * reply keeps the finding lines themselves; headings and denials are retained only when the whole
 * reply fits, since their association cannot be bounded. */
function collectSalvage(text: string): { lines: string[]; last: string; evidence: boolean } {
  const head: string[] = [];
  const tail: { line: string; shaped: boolean }[] = [];
  const headMax = Math.floor(PROOF_SALVAGE_MAX / 2);
  let headBytes = 0;
  let tailBytes = 0;
  let headClosed = false;
  let last = "";
  let evidence = false;
  const keepContext = text.length <= PROOF_SALVAGE_MAX;

  const retainTail = (line: string, shaped: boolean): void => {
    const capacity = Math.max(0, PROOF_SALVAGE_MAX - headBytes - (head.length > 0 ? 1 : 0));
    if (line.length > capacity) return;
    while (tail.length > 0 && tailBytes + line.length + (tail.length > 0 ? 1 : 0) > capacity) {
      // Finding-shaped lines are the durable evidence; prose stated around them is disposable.
      // Keep those lines when space is tight instead of letting later prose evict them.
      let removeAt = tail.findIndex((entry) => !entry.shaped);
      if (removeAt < 0) {
        if (!shaped) return;
        removeAt = 0;
      }
      const removed = tail.splice(removeAt, 1)[0] as { line: string };
      tailBytes -= removed.line.length + (tail.length > 0 ? 1 : 0);
    }
    const extra = line.length + (tail.length > 0 ? 1 : 0);
    if (tailBytes + extra > capacity) return;
    tail.push({ line, shaped });
    tailBytes += extra;
  };

  for (const line of replyLines(text)) {
    const trimmed = line.trim();
    if (trimmed !== "") last = trimmed;
    const shaped = proofLineShaped(trimmed);
    const stated = statesFinding(trimmed);
    // A section's bare `none` is context too; without it the heading reads as one finding.
    const context = isHeading(trimmed) || deniedLine(trimmed) || NONE.test(trimmed);
    if ((!keepContext && context) || (!shaped && !stated && !context)) continue;
    evidence ||= shaped || stated;
    if (!headClosed) {
      const extra = line.length + (head.length > 0 ? 1 : 0);
      if (headBytes + extra <= headMax) {
        head.push(line);
        headBytes += extra;
        continue;
      }
      headClosed = true;
    }
    retainTail(line, shaped);
  }
  return { lines: [...head, ...tail.map((entry) => entry.line)], last, evidence };
}

/** The finding-bearing lines of a reply, without retaining the rest of the reviewer's prose. */
export function proofSalvageLines(text: string): string[] {
  return collectSalvage(text).lines;
}

/** A reply for the bound-end reader, with one bounded fallback when nothing was filed. */
export function proofSalvageText(text: string): string {
  const { lines, last, evidence } = collectSalvage(text);
  // `last` comes only from complete lines in the reply. Never slice the raw tail: a mid-line
  // fragment can otherwise become a grammar-valid finding.
  return evidence ? lines.join("\n") : last.slice(0, 1000);
}

/**
 * Where a truthful "no findings" section stands, as `[first line, lines]`: `Findings: none`, or a
 * skippable heading whose next non-blank line is an exact "none".
 */
function deniedSection(lines: readonly string[]): [number, number] | undefined {
  const at = lines.findIndex((l) => /^[#*\s]*findings\b/i.test(l));
  if (at < 0) return undefined;
  const line = lines[at] as string;
  const value = /^[#*\s]*findings[*\s]*:(.*)$/i.exec(line)?.[1];
  if (value !== undefined && NONE.test(value)) return [at, 1];
  const next = lines.findIndex((l, i) => i > at && l !== "");
  return isHeading(line) && next > 0 && NONE.test(lines[next] as string)
    ? [at, next - at + 1]
    : undefined;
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
    if (fixed === line || (!reads(fixed) && !deniedLine(fixed))) return line;
    if (plain !== line) kinds.add("bold");
    if (fixed !== plain) kinds.add("case");
    return fixed;
  });
  const skipped: string[] = [];
  const at = lines.findIndex(isHeading);
  // The exemption is the one shared rule: a denial clears the reply only while no OTHER line is shaped
  // like a finding, and the heading path must agree with it — `Findings: none` is both a heading and the
  // denial, and its disclosure (the SKIPPED row) belongs to the section path below.
  const onlyDenial = denialExemption(lines).values().next().value as string | undefined;
  if (
    at >= 0 &&
    (lines[at] as string) !== onlyDenial &&
    coversOnlyFindings(lines, at, reads, done)
  ) {
    kinds.add("heading");
    skipped.push(...lines.splice(at, 1));
  }
  const denied = lines.some(reads) ? undefined : deniedSection(lines);
  if (denied !== undefined) {
    kinds.add("heading");
    skipped.push(...lines.splice(...denied).filter((l) => l !== ""));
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

/** The finding keyword, the punctuation that announces a value, and the value after it (`Findings: none
 *  - no defect provable`). A keyword that ends the line carries no value and matches nothing. */
const KEYWORD_VALUE =
  /^\W*(?:\d+[.)]\s*(?:\*+\s*)?)?(?:critical\s+)?findings?\b[*_\s]*[:\-\u2013\u2014](.+)$/;

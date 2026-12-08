/**
 * lean-direct-proof-denial — whether the value after a finding keyword denies the finding outright.
 *
 * A proof reviewer denies a finding with the none sentinel and then often appends its own reasoning
 * after a dash: `FINDING: none - no defect provable red at head and green at base`. The strict grammar
 * reads no such line, so unless this says "denial" the line is an unreadable finding line and the review
 * is lost. The decision is about the WHOLE value after the keyword and never about the word `none`
 * somewhere inside it: a value that parts the sentinel (`none of the inputs is validated`), conjoins a
 * second assertion (`none, but auth is bypassed`) or anywhere asserts behaviour states a finding, so an
 * exemption here can never launder a dropped finding into a clean review.
 *
 * The word classes live in `lean-direct-proof-denial-words.ts` and are consulted as array scans.
 */

import {
  ASSERTS,
  CLAIM_START,
  DENIAL_COPY,
  DENIAL_OBJECT,
  DENIAL_QUANT,
  DENIAL_WORD,
  META,
  has,
} from "./lean-direct-proof-denial-words.ts";

/** A determiner on its own: safe inside an aside naming what was checked (`see the notes below`). */
const DETERMINER = [
  "a",
  "all",
  "an",
  "any",
  "both",
  "each",
  "every",
  "some",
  "the",
  "this",
  "those",
];

/** Whether a group of words reads as a denial: a sentinel, or a sentinel plus words that say it holds. */
function wordsDeny(cs: readonly string[]): boolean {
  if (cs.length === 0) return true;
  return (
    has(DENIAL_WORD, cs[0] as string) &&
    cs
      .slice(1)
      .every(
        (w) => has(DENIAL_COPY, w) || has(DENIAL_OBJECT, w) || has(DENIAL_QUANT, w) || has(META, w),
      )
  );
}
/** A whole value that is a lone denial sentinel: `none`, `0`, `n/a`, `nothing to report`. */
const BARE_DENIAL =
  /^[\W_]*(?:none|nothing|zero|0|n\/a|na|nil|neither|no\s+(?:findings?|defects?|issues?|bugs?|problems?))(?:\s+found|\s+to\s+report|\s+reported)?\W*$/i;
/** One denial per severity (`CRITICAL: none, HIGH: 0`): such a group stands for one sentinel. */
const TALLY_GROUP =
  /(?:critical|high|medium|low)[*_]*[:|][*_\s]*(?:none(?:\s+found)?|0|n\/a|na|nil|neither|nothing(?:\s+found|\s+to\s+report)?|no\s+(?:findings?|defects?|issues?|bugs?|problems?)(?:\s+found|\s+to\s+report)?)/gi;

/** The words of a clause: a run of letters or digits, so punctuation carries no weight. */
const WORD = /[A-Za-z0-9]+/g;
const words = (clause: string): string[] =>
  [...clause.matchAll(WORD)].map((x) => (x[0] as string).toLowerCase());
/** A dash, en dash, em dash or ellipsis: what the reviewer puts between a denial and its aside. */
const DASHES = ["-", "\u2013", "\u2014", "\u2026"];
/** A clause the reviewer set off in brackets or parens: `(nothing to report)`. Explicit delimiters,
 *  one anchor and no quantifier, so the test is linear. */
const BRACKETED = /^[\s"'`]*[([(][^()\[\]]*[)\]][\s"'`]*$/;
/** Padding that may sit before an aside's dash: spacing and the characters a value is dressed in. */
const PADDING = /^[\s"'`()[\]{},.]*$/;
/** Whether a dash sits between two words of the clause, splitting denial from aside, or opens it after
 *  the padding a value is dressed in (`- no defect provable`, `(nothing to report)`, `"none"`). */
function carriesDash(clause: string): boolean {
  const cs = clause.split(WORD);
  for (const gap of PADDING.test(cs[0] as string) ? cs : cs.slice(1)) {
    for (const ch of gap) {
      if (DASHES.includes(ch)) return true;
    }
  }
  return false;
}
/**
 * A sentence break inside a value: punctuation followed by a word no dash introduces, so what follows is
 * a second assertion (`none. The parser drops x`). The space class is spelled `[^\S\r\n]` rather than
 * `\s` to keep it free of a character a quantifier could re-enter, which keeps the scan linear.
 */
const BREAK = /[.!?;:](?![)\]]*[^\S\r\n]*[-\u2013\u2014\u2026])[^\S\r\n]*[A-Za-z0-9]/;
/** The words a clause may carry after a dash without claiming anything: never an assertion, never a
 *  relator, never a connective that opens a further claim. */
function asideIsSafe(cs: readonly string[]): boolean {
  for (const w of cs) {
    // A judging adjective of a bare denial (`provable`, `found`) is not an assertion about behaviour.
    if (has(ASSERTS, w) && !has(DENIAL_COPY, w)) return false;
    // The aside may name what was checked (`no defect provable`), but it may not open a claim about it:
    // a connective or relator (`but auth is bypassed`, `of the inputs`) is a claim's opening, while a
    // determiner merely pointing at a noun (`see the notes below`) says nothing about the change.
    if (has(CLAIM_START, w) && !has(DETERMINER, w)) return false;
  }
  return true;
}

/** Whether one clause of a value holds nothing but denial. */
function clauseDenies(clause: string, leading: boolean): boolean {
  const cs = words(clause);
  if (cs.length === 0) return true;
  if (wordsDeny(cs)) return true;
  // The group that carries the sentinel must be made of denial words: a word outside the classes in it
  // is a claim the reviewer is making (`none, x`). Only a dash inside that group splits the sentinel
  // from an aside, which is then judged on its words alone and tolerates one nobody recognises.
  if (!leading || !carriesDash(clause)) return false;
  return asideIsSafe(cs);
}

/** `FINDING:`, `Findings:`, `FINDINGS -`, `**Finding:**` — the keyword and the value after it. */
const FINDING_VALUE = /^\W*(?:\d+[.)]\s*(?:\*+\s*)?)?(?:critical\s+)?findings?\b[\W_]*(.*)$/i;

/** Whether a line opened with the `FINDING:` keyword denies the finding outright: the none sentinel with
 *  nothing after it but padding and the reviewer's own commentary on its review. A grammar finding
 *  (`FINDING: HIGH | … | none of the inputs …`) never reads as a denial — its value opens with a
 *  severity, not with the sentinel — so this cannot drop a finding whose prose merely holds `none`. */
export function deniesFindingKeywordLine(line: string): boolean {
  const m = FINDING_VALUE.exec(line);
  if (m === null) return false;
  // The keyword with nothing after it at all (`Findings:`) denies outright; a keyword standing over a
  // section (`**Findings**` then prose) does not, because only the line's own value is read here.
  const value = m[1] as string;
  if (value.trim() === "") return true;
  return deniesFindingValue(value);
}

/**
 * Whether the value after a severity or finding keyword denies the finding outright: the none sentinel
 * with nothing after it but padding and the reviewer's own commentary on its review, as in
 * `none - no defect provable red at head and green at base`. A tally of one denial per severity
 * (`CRITICAL: none, HIGH: 0`) folds to a sentinel and denies as well.
 */
export function deniesFindingValue(value: string): boolean {
  if (BREAK.test(value)) return false;
  // A lone sentinel, possibly wrapped in the reviewer's own brackets (`(nothing to report)`) or
  // emphasised (`**none**`); emphasis is padding, so it is stripped before the test.
  const bare = value.replace(/[*_]+/g, "");
  if (BARE_DENIAL.test(bare) || (BRACKETED.test(bare) && wordsDeny(words(bare)))) return true;
  const folded = value.replace(TALLY_GROUP, "none");
  if (BARE_DENIAL.test(folded)) return true;
  const parts = folded.split(/[,;:!?]+/);
  return parts.every((clause, i) => clauseDenies(clause, i === 0));
}

/** Whether a line was written as a denial: the finding keyword with the none sentinel as its value.
 *  A keyword nothing punctuates after (`**Findings`, `### Findings`) is a heading that introduces a
 *  section rather than a value, so it never reads as a denial and the section under it is still judged. */
export function isDenialLine(line: string): boolean {
  // The keyword must be punctuated (`Findings:`, `Findings -`): a keyword dressed only in emphasis
  // (`**Findings`, `### Findings`) names the section below it and states what stands under it.
  if (!KEYWORD_PUNCT.test(line)) return false;
  const m = FINDING_VALUE.exec(line);
  if (m === null) return false;
  // A heading carries no value of its own: `Findings:` alone is a heading, whose denial belongs on the
  // line under it, and reading it as a denial here would swallow a reply whose section contradicts it.
  const value = (m[1] as string).trim();
  if (value === "") return false;
  return deniesFindingValue(value);
}

/** The finding keyword with the punctuation that announces a value after it (`Findings:`, `Findings -`). */
const KEYWORD_PUNCT =
  /^\W*(?:\d+[.)]\s*(?:\*+\s*)?)?(?:critical\s+)?findings?\b[\W_]*[.:\-\u2013\u2014]/i;

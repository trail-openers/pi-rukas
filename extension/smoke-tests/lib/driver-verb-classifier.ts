/**
 * driver-verb-classifier — the classifier behind the rename-completion gate
 * (`test-driver-verb-grep.ts`): does this text still name the OLD driver as the
 * main `work` verb?
 *
 * Exported as a module, rather than living inside the test file, so the gate's canary
 * drives the EXACT function the shipped gate runs — a copy of the regex in the fixture
 * would prove the fixture works, not the gate. The gate's file, this classifier and the
 * canary all live under `extension/smoke-tests/`, outside both scan sets, so the pattern
 * literals here can never be the hit they hunt.
 *
 * The rule is the issue's, stated once: a line is split into cells on `|` first (so a
 * cell naming an alternate verb cannot exempt a neighbouring cell), each cell is split on
 * the house clause boundary, and the cell containing a hit is exempt iff that clause
 * names an alternate verb. A clause with no alternate is a residual: it still tells a
 * reader the old driver is the verb.
 *
 * `CLAUSE_BREAK` is the house boundary, moved here from `test-oo-prompt-hygiene.ts` so the
 * two gates share one definition and cannot drift.
 */

/** Clause boundaries inside a line: punctuation or a coordinating conjunction. */
export const CLAUSE_BREAK = /[.,;:!?()]|\b(?:so|and|but|then|or|while|because)\b/i;

/** The alternate verbs that exempt a clause, as whole argv tokens. The trailing class is
 * not decoration: a word boundary ends at the hyphen too, so `\b` alone would let
 * `work-classic 42` read as a bare `work-classic`. The bare `work` never exempts. */
const ALTERNATE_VERB = /\bwork-(?:classic|lean)(?![\w-])/;

/** The old driver named as the work verb: the bin word immediately before the bare verb.
 *
 * The lookbehind rejects a word character but allows the hyphen, because the bin is
 * spelled `pi-rukas-headless` — a lookbehind that rejected `-` too matches nothing in the
 * real invocation, which is how the first draft reported a clean tree that is not clean.
 * The trailing lookahead is load-bearing the other way: a word boundary alone also matches
 * at the hyphen of `work-lean`, so without it an alternate spelling is scored as a hit and
 * a clause naming `work-lean` is held to be the very residual it exists to exempt. */
const OLD_DRIVER_WORK_VERB = /(?<!\w)headless\s+work(?![-\w])(?=[\s;`)]|$)/;

/** The cell a hit is judged in: a markdown TABLE ROW is split on `|` FIRST, so a clause
 * boundary inside one cell never reaches into another. Non-table lines are one cell.
 *
 * "Table row" is decided on the markdown, not on the presence of a pipe: a shell pipeline
 * inside a code span (`echo 5 | xargs '…'`) is an ordinary sentence, and treating it as a
 * row cut the line at the pipe and dropped the clause that named the alternate verb. A row
 * is what markdown calls one: it begins with `|`, or is a pipe-delimited set of cells. */
function cellOf(line: string, at: number): string {
  if (!isTableRow(line)) return line;
  let offset = 0;
  for (const cell of line.split("|")) {
    if (at < offset + cell.length + 1) return cell;
    offset += cell.length + 1;
  }
  return "";
}

/** A markdown table row: leading `|`, or pipe-separated cells with no other structure. */
function isTableRow(line: string): boolean {
  const t = line.trimStart();
  if (t.startsWith("|")) return true;
  // A row without leading/trailing pipes still has to look like one: at least two cells,
  // every cell non-empty, and no backtick spanning the pipes (which would mean the pipes
  // are shell syntax inside a quotation, not cell separators).
  if (!t.includes("|")) return false;
  if (/`/.test(t)) return false;
  return t.split("|").filter((c) => c.trim() !== "").length >= 2;
}

/** The clause a hit sits in.
 *
 * Two shapes, because the house boundary set treats a backtick as a delimiter and a doc
 * quotes the verb as one code span:
 *
 * - A hit INSIDE a code span is judged on that span and the prose up to the end of its
 *   enclosing bracket. Judging it on the bare boundary-split fragment would give the empty
 *   string — the character immediately before the verb is the span's own opening backtick,
 *   which is itself a boundary — and every quoted invocation would be a residual no matter
 *   what the sentence said about it. Widening to the span's tail is what lets the line the
 *   rename wrote (`\`pi-rukas-headless work 42\` is the lean verb, and its `work-lean` key
 *   too`) exempt itself.
 * - A hit in bare prose is judged on the house clause: the cell text back to the last
 *   boundary before it. That is the rule the issue states, and it is what keeps a hit whose
 *   sentence names no alternate a residual.
 *
 * Either way the reach stops at the enclosing bracket, so an alternate in a LATER sentence
 * of the same line never excuses an earlier hit. */
function clauseOf(line: string, at: number, end: number): string {
  const cell = cellOf(line, at);
  const open = cell.lastIndexOf("`", at);
  const close = cell.indexOf("`", end);
  if (open < 0 || close < 0 || close < end) {
    return cell.split(CLAUSE_BREAK).pop() ?? "";
  }
  const tail = cell.slice(close + 1);
  // The clause's START, in the text after the span. Bounded by the character that opens
  // what the span sits in — `(`, `[`, `{` or `"` — and otherwise by the first boundary
  // after position 0. Bounding at 0 is wrong and measured: a sentence that opens with its
  // own boundary (`… so the \`work-lean\` key included: \`<bin> work 5\;\``) had its whole
  // preamble dropped and its quoted invocation read as a residual.
  const at0 = /^[[{("]/.exec(tail) ? 1 : (tail.split(/[[{("]/)[0] ?? "").length;
  const cut = Math.max(at0, (tail.split(CLAUSE_BREAK)[0] ?? "").length);
  return cell.slice(open, close + 1) + tail.slice(0, cut);
}

/** One unexempted hit: 1-based line number and the normalised line. */
export interface DriverVerbHit {
  lineNo: number;
  line: string;
}

/** Every unexempted hit in a piece of text — the classifier the gate runs over each
 * scanned file, and the canary runs over its in-memory fixture. At most one hit per line:
 * the gate counts offending lines, not occurrences. */
export function oldDriverVerbHits(text: string): DriverVerbHit[] {
  const out: DriverVerbHit[] = [];
  text.split("\n").forEach((raw, i) => {
    const m = OLD_DRIVER_WORK_VERB.exec(raw);
    if (m === null) return;
    const at = m.index ?? 0;
    if (ALTERNATE_VERB.test(clauseOf(raw, at, at + m[0].length))) return;
    out.push({ lineNo: i + 1, line: raw.replace(/\s+/g, " ").trim() });
  });
  return out;
}

/** The unexempted hit count the gate prints for each scan set. */
export function countOldDriverVerbHits(text: string): number {
  return oldDriverVerbHits(text).length;
}

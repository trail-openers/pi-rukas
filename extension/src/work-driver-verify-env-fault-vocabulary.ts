/**
 * work-driver-verify-env-fault-vocabulary — the line vocabulary the
 * environment-fault verdict is judged with, in one file so the two questions it
 * answers ("did a runner report a failure?", "does this line name a missing
 * module?") have exactly one answer each.
 *
 * The reason this is not restated where it is used: the fault's whole judgement
 * is `every module failed to import AND no test row ran`, and each half of that
 * sentence is a vocabulary. When the two vocabularies live in two places, the
 * two halves drift, and the drift is silent — the direction it drifts in decides
 * whether a real red run gets blamed on the change (an under-wide row vocabulary)
 * or a real environment fault costs a wasted corrective round (an over-wide one).
 * The reader in `work-driver-verify-env-fault.ts` is the only consumer, and it
 * asks both questions of the SAME line it de-coloured, so a line cannot be a row
 * to one predicate and the fault's evidence to the other.
 *
 * The vocabulary is deliberately WIDER than the shared failure table
 * (`work-driver-verify-failures.ts`) and is a VETO only: its sole effect is to
 * refuse the environment-fault verdict, which returns the run to what it was
 * before that arm existed — a code failure with a corrective round. It never
 * makes a judgement of its own, so it is not a sixth private dialect regex
 * (the #1762 defect): the table stays the thing that names the failing line.
 */

import { classifyFailureLine } from "./work-driver-verify-failures.ts";
import { looksLikeMissingDeps } from "./worktree-provision.ts";

/**
 * The scan width a single line's predicates see, in code units.
 *
 * The bound the line keeps its meaning by: the shared table clips at
 * `FAILURE_LINE_SCAN_MAX` and everything it can recognise in a line sits within
 * that window, so the arms here are asked over the same width. The cost it
 * prevents is the scan, not the line — a runner that prints one multi-megabyte
 * line (a progress bar written without newlines, a serialized fixture dump)
 * would otherwise cost the whole gate its time once.
 */
const LINE_SCAN_MAX = 8 * 1024;

/** A missing-module / unresolvable-import line: the SAME predicate the
 *  provisioning probes speak with, not a sixth private regex — this fault and
 *  the deps gate must never disagree about what a missing dependency is. */
export function isImportErrorLine(line: string): boolean {
  return looksLikeMissingDeps(line);
}

/**
 * A row shape the shared table has no entry for: the naming forms whose whole
 * job is to name a check that ran, and whose detail routinely quotes the missing
 * module that killed it. The table answers them only through the word vocabulary
 * (an accident of the phrase), so a naming row is recognised here rather than
 * left to chance: `not ok 5 - svc: ModuleNotFoundError` and
 * `1) api returns 1: Cannot find module 'y'` are rows, where a bare
 * `ModuleNotFoundError: …` or an `ERROR path::name` collection report is not.
 *
 * The marker may be followed by its case name with OR without the separator
 * (`1) api returns 1:` and `1)api returns 1:`, `● svc › case 1` and
 * `●svc › case 1`, `not ok 1 - svc` and `notok 1 - svc`): a runner's progress
 * overwrite can swallow the space between the marker and the case, and the row
 * is still the row. One optional space keeps the arm honest — a marker then
 * whitespace-then-nothing (`1)  `) names no case, and a mid-line `notok` is
 * prose because the whole arm stays `^`-anchored.
 */
const NAMING_ROW_SHAPE = new RegExp(
  [String.raw`^\s*not\s*ok\b`, String.raw`^\s*\d+\)\s?\S`, String.raw`^\s*[●✕✖✗✘×]\s?\S`].join("|"),
  // Case-insensitive for the ONE arm whose letters are words (`not ok` — a
  // runner may print `NOT OK`); the digit and glyph arms carry no letters, so
  // the flag costs them nothing and a per-arm split would only duplicate the
  // alternation.
  "i",
);

/**
 * The words every runner in the field family prints when a check was judged and
 * lost, which the shared table has no shape for, as ONE array of source strings
 * so every reader here carries one vocabulary: jest's `● name › case` blocks and
 * its `Tests: 4 failed, 900 passed` summary, mocha's `1) api:` and `5 failing`,
 * cargo's `test result: FAILED. 40 passed; 7 failed`, ctest's
 * `The following tests FAILED:`, cucumber's `Failed scenarios:`, and the shapes a
 * run can be red on and still be answered "no failure was reported": a Python
 * `AssertionError` or a `Traceback` whose last line is one, Go's `exit status 1`,
 * jest's `Expected:`/`Received:` pair and `expect(received)`, npm's
 * `npm ERR! Test failed`, cargo's `error: test failed` and its `panicked at`
 * header, and the cross glyphs a runner puts before a failing case.
 *
 * Built from source strings rather than literals because the alternation carries
 * both a leading `^` arm and a bare-word arm, and the repo's regex-literal lint
 * reads `|(` after such an anchor as a mistake; and because the traceback family
 * is read in ORDER ({@link judgeFaultStreamLine}), which one flat alternation cannot express.
 */
const RUNNER_FAILURE_WORDS = [
  String.raw`\b(?:FAILED|FAIL|failing|failed|failures?)\b`,
  String.raw`^\s*(?:\d+\)\s?\S|[●✕✖✗✘×]\s?\S|not\s*ok\b)`,
  String.raw`test result: FAILED`,
  String.raw`Failed scenarios`,
  String.raw`^\s*---\s+FAIL:`,
  String.raw`^\s*(?:Expected|Received):`,
  String.raw`\bAssertionError\b`,
  String.raw`\bpanicked at\b`,
  String.raw`\bexit status [1-9]\d*`,
  // Anchored, and anchored BOTH ends, for two reasons that are not decoration:
  // an un-anchored `={3,}\s*FAILURES\s*={3,}` backtracks quadratically on a long
  // run of `=` (measured ~55 ms for one 8 KiB line of `=`, against 1 ms at
  // 1 KiB), and a runner's divider rule is exactly that run; and pytest prints
  // the banner alone on its line, so the whole line IS the shape this word
  // names. The `^\s*`/`\s*$` frame keeps the indented form a verbose runner
  // prints while costing the pathological line nothing.
  String.raw`^\s*={3,}\s*FAILURES\s*={3,}\s*$`,
  String.raw`\bexpect\(received\)`,
  String.raw`npm ERR!\s*Test failed`,
  String.raw`\berror: test failed`,
] as const;

/**
 * The shapes a run can be red on and still be answered "no failure was
 * reported", which the table refuses rather than recognising: Go's `panic:` and
 * `goroutine N [running]:` dump headers, and the multiplication-sign cross a
 * runner puts before a failing case where the table only carries the
 * ballot-box cross.
 */
const REFUSED_FAILURE_SHAPES = [
  String.raw`\bpanic:`,
  String.raw`\bgoroutine\s+\d+\s+\[`,
  String.raw`^\s*×\s+\S`,
] as const;

/**
 * Lines that are never a runner's own failure report, whatever else they carry:
 * pytest's `short test summary info` banner. pytest prints that banner on an
 * all-collection-error run too, and the genuine fault's own stream carries it,
 * so a run whose ONLY letters are that banner names no verdict either way and
 * stays the fault's evidence. The `=== FAILURES ===` banner is the opposite case
 * and sits in {@link RUNNER_FAILURE_WORDS}: it heads the detail of the checks
 * that lost, and an all-collection-error run never prints it.
 */
const NEVER_A_FAILURE_REPORT = [String.raw`short test summary info`] as const;

/** The word family as one alternation, so no two readers carry two vocabularies. */
const RUNNER_FAILURE_VOCABULARY = new RegExp(
  [...RUNNER_FAILURE_WORDS, ...REFUSED_FAILURE_SHAPES].join("|"),
  "i",
);

/** Never-a-failure-report as one alternation. */
const VETO_EXCLUDED = new RegExp(NEVER_A_FAILURE_REPORT.join("|"), "i");

/**
 * The vocabulary arm for a Python traceback. A BARE
 * `Traceback (most recent call last):` is deliberately NOT a vocabulary word:
 * real pytest collection output prints exactly that line inside every
 * `ERROR collecting …` block — verified by running `python3 -m pytest -q`
 * against a tree whose three modules each import a package that is not
 * installed, where every block reads `Traceback:` → the import machinery's
 * frames → `E   ModuleNotFoundError: …` — so vetoing on the start line alone
 * vetoes the very stream this fault exists for. The arm therefore opens on the
 * start line and only vetoes once an assertion line closes it; a collection
 * error never prints one, because its last line is the import error.
 */
const TRACEBACK_START = new RegExp([String.raw`\bTraceback \(most recent call last\):`].join("|"));

/** The line a traceback ends on when a check was judged and lost. */
const ASSERTION_LINE = new RegExp(
  [String.raw`\bAssertionError\b`, String.raw`^\s*assert\b`].join("|"),
);

/**
 * One line's verdict, in the questions the fault's scan asks of it.
 *
 * Kept as one value so a line is judged ONCE per reading: the row predicate
 * costs a pass through the failure table plus the vocabulary, and asking it
 * twice for the same bytes doubles the cost of every stream for no second fact.
 *
 * The table first, because a recognised shape is the stronger claim; then the
 * vocabulary, for the dialects the table has no entry for. An import-error line
 * is exempt — `Failed to import module x` carries the word `failed` and says
 * precisely that a module imported nothing, which is the fault's evidence rather
 * than a veto of it — UNLESS the line also names a check: a line cannot both be
 * one row that ran and lost and evidence that nothing was judged, and the naming
 * shape is the stronger claim.
 */
export interface FaultLineVerdict {
  /** True when the line reports a runner's own failure, or is a naming row. */
  row: boolean;
  /** True when the line names a missing module / unresolvable import. */
  importError: boolean;
  /** True when the line opens a traceback (the caller awaits its close). */
  opensTraceback: boolean;
}

/**
 * Ask the fault's questions of one already-stripped, already-trimmed line.
 *
 * `isNamingRow` is passed in rather than re-derived because the caller asks the
 * same question of a second reading of the same bytes (the segment after the
 * line's last carriage return) and the two readings must be judged by one rule.
 */
export function judgeFaultLine(
  line: string,
  isNamingRow: boolean = NAMING_ROW_SHAPE.test(line),
): FaultLineVerdict {
  const kind = classifyFailureLine(line);
  // The single documented exception: `ERROR path::name` is a collection report.
  if (kind !== undefined && kind.shape !== "pytest-error") {
    return { row: true, importError: false, opensTraceback: false };
  }
  if (isNamingRow) return { row: true, importError: false, opensTraceback: false };
  const importError = isImportErrorLine(line);
  if (importError) return { row: false, importError, opensTraceback: false };
  if (TRACEBACK_START.test(line)) return { row: false, importError: false, opensTraceback: true };
  return { row: carriesFailureVocabulary(line), importError, opensTraceback: false };
}

/** Does one line carry a runner's failure word, or the assertion closing a traceback? */
function carriesFailureVocabulary(line: string): boolean {
  const window = line.length > LINE_SCAN_MAX ? line.slice(0, LINE_SCAN_MAX) : line;
  if (VETO_EXCLUDED.test(window)) return false;
  return RUNNER_FAILURE_VOCABULARY.test(window) || ASSERTION_LINE.test(window);
}

/**
 * The traceback arm, as state carried across the lines of one stream.
 *
 * `none` → nothing is pending; `awaiting` → a `Traceback (most recent call
 * last):` was seen and the lines after it are still part of that traceback;
 * `closed` → the traceback ended on its import error (the collection-block
 * shape), so the arm is spent and the next `Traceback` has to open it again —
 * a pending flag left standing would hand a veto to an unrelated line further
 * down the stream.
 */
export type FaultTracebackState = "none" | "awaiting" | "closed";

/**
 * Judge one line, carrying the traceback arm across the stream.
 *
 * The caller hands the line in both readings it judges (the de-coloured whole,
 * and the segment after the line's last carriage return) and takes back the
 * arm's new state, so the ORDER the traceback is read in stays a property of
 * this module rather than of a loop that could reorder the two readings.
 */
export function judgeFaultStreamLine(
  line: string,
  traceback: FaultTracebackState,
): { verdict: FaultLineVerdict; traceback: FaultTracebackState } {
  const verdict = judgeFaultLine(line);
  if (verdict.opensTraceback) return { verdict, traceback: "awaiting" };
  if (verdict.row) return { verdict, traceback: traceback === "awaiting" ? "none" : traceback };
  if (verdict.importError)
    return { verdict, traceback: traceback === "awaiting" ? "closed" : traceback };
  // The only route to a veto on a traceback: a bare `Traceback` line names
  // nothing, and the assertion line that closes it does.
  if (traceback === "awaiting" && ASSERTION_LINE.test(line))
    return {
      verdict: { row: true, importError: false, opensTraceback: false },
      traceback: "none",
    };
  return { verdict, traceback };
}

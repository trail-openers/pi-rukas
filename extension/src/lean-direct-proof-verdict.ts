/**
 * lean-direct-proof-verdict — reading ONE red run of a check: does its output say it failed on an
 * assertion, which is the only red the proof review can prove anything from, or does it say the check
 * never reached its assertions at all.
 *
 * Two texts are read, never one. `ASSERTION` is asked of the whole merged stdout+stderr: a red holding
 * any recognised assertion form is the check making a claim and losing it, and that includes this
 * repository's own house test style — a line led by the cross mark `✗` naming the row that failed, then
 * exit code 1, which is what the assert rig (`extension/smoke-tests/lib/assert-rig.ts`, and its twin
 * `makeAssert` in `lib/lean-engine-fixtures.ts`) prints for every failing row of every `test-*.ts`
 * under `extension/smoke-tests/`. `NOT_REACHED` is asked of the output with the cross-mark rows CUT
 * first: a rig row that QUOTES a missing file or a syntax error is an assertion the check made and
 * lost, and quoting it must not hand the run to the not-reached vocabulary, while the same words in a
 * bare traceback — where no cross mark exists to cut — still say the harness died before any assertion
 * ran. The vocabulary is still asked BEFORE any assertion form, as it always was: a red that quotes one
 * of them proves nothing — `test-lean-direct-proof-review-checks.ts` row A3 pins the caller's arm order,
 * `test-lean-direct-proof-check-tails.ts` T-ORDER-1 pins cut-then-vocabulary, T-ASSERTION-3 pins a bare
 * mark, and T-PRECEDENCE-1 pins the arms that run before either vocabulary (#2952).
 *
 * One definition of a rig row serves both readings, so the trade-off is deliberate: a line the judge
 * will not accept as an assertion is a line it will not cut either, which means a bare cross mark or a
 * mark mid-line can no longer hide a not-reached word on its own line — a word the row itself asserts
 * still does (#2952).
 */

/**
 * The cross-mark row as the assert rig prints one: leading whitespace, the mark, blanks, then at least
 * one message character, up to the end of its line. A mark with no message after it, or one sitting
 * mid-line, is not the rig's row: it neither counts as an assertion nor gets cut, because the cut and
 * the assertion form are the ONE shape here — what the judge refuses to believe was asserted, it also
 * refuses to remove. The same anchor `work-driver-verify-shapes.ts` uses for its `assertion-mark`
 * shape, with the blanks a row may carry between the mark and its message, and the same line breaks
 * `work-driver-verify-support.ts` `splitLines` treats as breaks (#2952).
 */
const CROSS_MARK_ROW = String.raw`^[ \t]*\u2717[ \t]+\S[^\r\n\u2028\u2029]*`;
/** The whole row, every row of the output: what the not-reached vocabulary is asked WITHOUT. */
const CROSS_MARK_ROWS = new RegExp(CROSS_MARK_ROW, "gm");
/** One row of the output, anchored at its line start: the cross-mark arm of the assertion form. */
const CROSS_MARK_ASSERTION = new RegExp(CROSS_MARK_ROW, "m");

/** Output that says the check FAILED ON AN ASSERTION: the only red that can prove anything. */
const ASSERTION =
  /\bAssertion(?:Failed)?Error\b|\bassertion failed\b|\bassertion `[^`]*` failed|\bexpect\(received\)|^E\s+assert\b|^--- FAIL: |\bComparisonFailure\b/m;
/** Output that says the check never reached its assertions: collection, import, syntax, setup. */
const NOT_REACHED =
  /ModuleNotFoundError|\bImportError\b|\bSyntaxError\b|\bIndentationError\b|errors? during collection|\bERROR collecting\b|collected 0 items|no tests ran|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|command not found|No such file or directory|\[build failed\]|\[setup failed\]|fixture '[^']*' not found|error\[E\d{4}\]/i;

export const SETUP_ERROR = "failed on a collection, import or setup error";

/** The missing-module line of a red run: a setup error only when the base says the same (the judge's to ask). */
export const moduleErrorOf = (output: string): string | undefined =>
  /ModuleNotFoundError: .+/.exec(output.replace(CROSS_MARK_ROWS, ""))?.[0].trim();

/**
 * Why one red run's `output` cannot count as an assertion failure, or `undefined` when it does. The
 * caller has already ruled out a timeout, a green run and a run whose command could not start.
 */
export function redNotAnAssertion(output: string): string | undefined {
  // The two texts are never the same one: the vocabulary is asked of the run WITHOUT its rig rows,
  // the assertion form of the run as printed. A mark that has no message after it is neither cut nor
  // an assertion, so it never becomes an assertion on its own and never hides a line beside it.
  const withoutRigRows = output.replace(CROSS_MARK_ROWS, "");
  if (NOT_REACHED.test(withoutRigRows)) return SETUP_ERROR;
  if (!CROSS_MARK_ASSERTION.test(output) && !ASSERTION.test(output))
    return "failed without an assertion failure";
  return undefined;
}

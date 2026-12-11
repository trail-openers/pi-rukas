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
 * of them proves nothing, which is what the A3 row of `test-lean-direct-proof-review-checks.ts` pins
 * (#2952).
 */

/**
 * A cross-mark row as the assert rig prints one: leading whitespace, the mark, blanks, then at least
 * one message character. A mark with no message after it, or one sitting mid-line, is not the rig's
 * row and never counts as an assertion — the same anchor `work-driver-verify-shapes.ts` uses for its
 * `assertion-mark` shape, with the blanks a row may carry between the mark and its message (#2952).
 */
const CROSS_MARK_ROWS = /^[ \t]*\u2717[^\n]*/gm;

/** Output that says the check FAILED ON AN ASSERTION: the only red that can prove anything. */
const ASSERTION =
  /\bAssertion(?:Failed)?Error\b|\bassertion failed\b|\bassertion `[^`]*` failed|\bexpect\(received\)|^E\s+assert\b|^--- FAIL: |\bComparisonFailure\b|^[ \t]*\u2717[ \t]+\S/m;
/** Output that says the check never reached its assertions: collection, import, syntax, setup. */
const NOT_REACHED =
  /ModuleNotFoundError|\bImportError\b|\bSyntaxError\b|\bIndentationError\b|errors? during collection|\bERROR collecting\b|collected 0 items|no tests ran|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|command not found|No such file or directory|\[build failed\]|\[setup failed\]|fixture '[^']*' not found|error\[E\d{4}\]/i;

/**
 * Why one red run's `output` cannot count as an assertion failure, or `undefined` when it does. The
 * caller has already ruled out a timeout, a green run and a run whose command could not start.
 */
export function redNotAnAssertion(output: string): string | undefined {
  // The two texts are never the same one: the vocabulary is asked of the run WITHOUT its rig rows,
  // the assertion form of the run as printed. A mark that has no message after it is cut with its
  // line, so it never becomes an assertion on its own.
  const withoutRigRows = output.replace(CROSS_MARK_ROWS, "");
  if (NOT_REACHED.test(withoutRigRows)) return "failed on a collection, import or setup error";
  if (!ASSERTION.test(output)) return "failed without an assertion failure";
  return undefined;
}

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
 * under `extension/smoke-tests/`. `NOT_REACHED` is asked with those cross-mark rows CUT: a rig row that
 * QUOTES a missing file or a syntax error is still an assertion the check made and lost, and only the
 * same words in a bare traceback — where no cross mark exists to cut — say the harness died before any
 * assertion ran. Asking NOT_REACHED first, on the whole output, read every house-style red as "not
 * reached" and so proved nothing at all (#2952).
 */

/** Output that says the check FAILED ON AN ASSERTION: the only red that can prove anything. */
const ASSERTION =
  /\bAssertion(?:Failed)?Error\b|\bassertion failed\b|\bassertion `[^`]*` failed|\bexpect\(received\)|^E\s+assert\b|^--- FAIL: |\bComparisonFailure\b|^[ \t]*\u2717[ \t]\S/im;
/** Output that says the check never reached its assertions: collection, import, syntax, setup. */
const NOT_REACHED =
  /ModuleNotFoundError|\bImportError\b|\bSyntaxError\b|\bIndentationError\b|errors? during collection|\bERROR collecting\b|collected 0 items|no tests ran|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|command not found|No such file or directory|\[build failed\]|\[setup failed\]|fixture '[^']*' not found|error\[E\d{4}\]/i;

/** `output` with every cross-mark row (the mark and its whole message) replaced by `with`. */
function crossMarkLines(output: string, with_: string): string {
  return output.replace(/^[ \t]*\u2717[^\n]*/gm, with_);
}

/**
 * Why one red run's `output` cannot count as an assertion failure, or `undefined` when it does. The
 * caller has already ruled out a timeout, a green run and a run whose command could not start.
 */
export function redNotAnAssertion(output: string): string | undefined {
  if (ASSERTION.test(output)) return undefined;
  if (NOT_REACHED.test(crossMarkLines(output, "")))
    return "failed on a collection, import or setup error";
  return "failed without an assertion failure";
}

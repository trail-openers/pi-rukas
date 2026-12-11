/** The pre-#2952 judge, asked in the ORIGINAL order: the vocabulary on the whole output first. */
const PRE_FIX_ASSERTION =
  /\bAssertion(?:Failed)?Error\b|\bassertion failed\b|\bassertion `[^`]*` failed|\bexpect\(received\)|^E\s+assert\b|^--- FAIL: |\bComparisonFailure\b/im;
const PRE_FIX_NOT_REACHED =
  /ModuleNotFoundError|\bImportError\b|\bSyntaxError\b|\bIndentationError\b|errors? during collection|\bERROR collecting\b|collected 0 items|no tests ran|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|command not found|No such file or directory|\[build failed\]|\[setup failed\]|fixture '[^']*' not found|error\[E\d{4}\]/i;

/**
 * The judge as it stood before #2952. Two names for the two halves of the restore, because a row
 * that pins one of them must not be satisfied by the other: `preFixRedNotAnAssertion` is the whole
 * pre-fix judge (both patterns AND the order they were asked in — the vocabulary on the whole
 * merged output, before any assertion form is read), and `preFixUnorderedRedNotAnAssertion` is the
 * same two patterns asked in the fixed order, which is the mutant that leaves the ordering defect
 * in place. Both are the classifier only: the arms that run before it (a timeout, a green run, a
 * runner that could not start, exit 126/127/null) stay the caller's.
 */
export function preFixRedNotAnAssertion(output: string): string | undefined {
  if (PRE_FIX_NOT_REACHED.test(output)) return "failed on a collection, import or setup error";
  if (!PRE_FIX_ASSERTION.test(output)) return "failed without an assertion failure";
  return undefined;
}

/**
 * The pre-#2952 patterns in the FIXED order: assertion first, then the vocabulary with the
 * cross-mark rows cut. Nothing recognises a cross-mark row, so a house-style red is still unproven,
 * and a rig row quoting a not-reached word is still read as never reaching its assertions — which
 * is what a row that pins the ORDER alone distinguishes.
 */
export function preFixUnorderedRedNotAnAssertion(output: string): string | undefined {
  if (PRE_FIX_ASSERTION.test(output)) return undefined;
  if (PRE_FIX_NOT_REACHED.test(output.replace(/^[ \t]*\u2717[^\n]*/gm, "")))
    return "failed on a collection, import or setup error";
  return "failed without an assertion failure";
}

/**
 * The #2952 candidate's own judge — the text the full review found defective. It reads the assertion
 * form FIRST (so a house cross-mark row is an assertion) and asks the not-reached vocabulary on the
 * output with the cross-mark rows cut, but its cut ended a row at `\n` only: on a CR-terminated rig
 * row the cut ran past the CR and swallowed the import error on the next line, so a run that never
 * reached its assertions read as PROVEN. Only `t6` of the recorded tails separates this restore from
 * the two above, and it is the row that pins the cut's line break.
 */
export function preFixCrBlindRedNotAnAssertion(output: string): string | undefined {
  if (/^[ \t]*\u2717[ \t]+\S/m.test(output) || PRE_FIX_ASSERTION.test(output)) return undefined;
  if (PRE_FIX_NOT_REACHED.test(output.replace(/^[ \t]*\u2717[^\n]*/gm, "")))
    return "failed on a collection, import or setup error";
  return "failed without an assertion failure";
}

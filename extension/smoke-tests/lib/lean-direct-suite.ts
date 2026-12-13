/**
 * lib/lean-direct-suite — the project suite the #2676 gate legs grade, as a project would ship one.
 *
 * The direct gate's two project legs ask a project's suite command two different questions: the
 * TIER leg runs it as a command line and grades the exit code, the ROSTER leg runs it again asking
 * for a per-test JUnit report and parses that. A fixture that scripted a verdict would prove the
 * stub, so these files make the gate red the way a project does — by having tests that fail.
 *
 * A test file is therefore a script that PASSES until the child breaks it, which is the only way a
 * case can turn a real leg red without scripting anything.
 */

/** The runner both legs call, named the way this repo's own `.pi/work.json` names its runner. */
export const SUITE_RUNNER = "run-all.sh";

/**
 * One base-commit suite file: the runner, or a test script. A test is executable and exits 0 until
 * the child's edit breaks it, so the gate's verdict follows what the child did rather than what the
 * case asserted.
 */
export function suiteFile(rel: string): [string, string] {
  if (rel === SUITE_RUNNER) return [rel, suiteScript()];
  return [rel, "#!/bin/sh\nexit 0\n"];
}

/**
 * The project's suite command. `verify.fast` runs the runner as a tier and `verify.roster` runs it
 * asking for a report, in the shape this repo's own `.pi/work.json` uses: `bash <runner> {dir}
 * {report}`, where the named interpreter swallows the script word so the runner is left with the two
 * words the gate renders.
 *
 * Both words are read by POSITION, not by what they look like: the report path's own parent is a
 * directory, so a `-d` test would mistake the tree for the report. And the tree the gate hands over
 * is where the CHECKOUT is, not where the suite is, so a leg that walked the tree's own path would
 * find no files and report "nothing ran". `$T` is the suite's directory, the one `verify.testDir`
 * names, read from the config the runner ships with — so the tier (bare, from the tree root) and the
 * roster (handed the checkout) both walk exactly the files the fold's rule calls tests.
 *
 * A report is written only when one was named: a stray file in the tree is a dirty tree, and a dirty
 * tree is a gate that judged nothing. A leg the wall kills never reaches the write, which is the
 * point: a cut roster has no verdict to report.
 */
export function suiteScript(): string {
  return [
    "#!/bin/sh",
    'R="${2:-}"',
    'T="$(sed -n \'s/.*"testDir":"\\([^"]*\\)".*/\\1/p\' .pi/work.json 2>/dev/null)"',
    '[ -n "$T" ] || T=tests',
    // The tests, run ONCE, their verdicts kept in one temp file. A runner that asked each test twice —
    // once for the exit, once for the report — would double what a slow suite costs every roster leg,
    // and a roster's per-test ask is already the slowest thing the gate does.
    'V="$(mktemp)"',
    'FAILED=""',
    'for f in "$T"/*_test.ts; do',
    '  [ -f "$f" ] || continue',
    '  n="$(basename "$f")"',
    '  if /bin/sh "$f" >/dev/null 2>&1; then',
    '    printf "%s pass\\n" "$n" >> "$V"',
    "  else",
    '    printf "%s fail\\n" "$n" >> "$V"',
    '    FAILED="yes"',
    "  fi",
    "done",
    'if [ -n "$R" ]; then',
    '  printf "<testsuite>" > "$R"',
    '  while read -r n v; do',
    '    [ -n "$n" ] || continue',
    '    if [ "$v" = pass ]; then',
    '      printf \'<testcase name="%s"/>\' "$n" >> "$R"',
    "    else",
    '      printf \'<testcase name="%s"><failure/></testcase>\' "$n" >> "$R"',
    "    fi",
    "  done < \"$V\"",
    '  printf "</testsuite>" >> "$R"',
    "fi",
    'rm -f "$V"',
    '[ -z "$FAILED" ] || exit 1',
    "exit 0",
    "",
  ].join("\n");
}

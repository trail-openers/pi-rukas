/**
 * lib/lean-caller-verify-fixture — the project a caller-verify row runs inside.
 *
 * The caller-verify rows are one suite split in three (#2892, #3252): `test-lean-caller-verify-run.ts`
 * drives the runs whose repository holds no `.pi/work.json`, `test-lean-caller-verify-run-record.ts`
 * the rows about a run's own record and its resume, and `test-lean-caller-verify-run-committed.ts`
 * the rows whose commands the BASE COMMIT states. All three judge the same project — the same eight
 * shell scripts, the same runner templates — and a row that read a different fixture in another file
 * would be a different assertion wearing the same name. So the fixture lives here, beside the rig it
 * is handed to, and no file restates it.
 *
 * `MIXED`'s two-report join is the part worth reading: a committed roster whose every test failed
 * is no colour at all (#2812), so the committed rows need a roster that reports one passing case
 * beside its failing one, at the head and at the base alike.
 */

/** A project test script that writes a JUnit report naming the cases it was given. */
export function suite(cases: string): string {
  return `printf '<testsuite>${cases}</testsuite>' > "$1"\n`;
}

const MIXED = [
  'rep="$1"',
  "sh t/pass.sh \"$rep.pass\"",
  "code=$?",
  "sh t/fail.sh \"$rep.fail\"",
  "code=$((code + $?))",
  "cat \"$rep.pass\" > \"$rep\"",
  "cat \"$rep.fail\" >> \"$rep\"",
  "rm -f \"$rep.pass\" \"$rep.fail\"",
  "exit $code",
].join("\n");

/** The project every caller-verify row runs inside: its own test scripts, as plain shell files. */
export const PROJECT: Record<string, string> = {
  "t/one.check.sh": "exit 0\n",
  "t/suite.sh": suite('<testcase name="a"/>'),
  "t/broken.sh": `${suite('<testcase name="a"><error/></testcase>')}echo "FAILED a"\nexit 1\n`,
  "t/pass.sh": `${suite('<testcase name="a"/>')}exit 0\n`,
  "t/fail.sh": `${suite('<testcase name="b"><error/></testcase>')}echo "FAILED b"\nexit 1\n`,
  "t/mixed.sh": `${MIXED}\n`,
  "t/empty.sh": suite(""),
  "t/all.sh": 'echo ran >> "$RIG_DIR/full"\n',
};

/** The five caller flags, with the defaults the rows pass when they name no override. */
export function commands(over: { full?: string; roster?: string } = {}): string[] {
  return [
    ...["--verify-full", over.full ?? "sh t/all.sh"],
    ...["--verify-test", "sh {file}"],
    ...["--verify-roster", over.roster ?? "sh t/suite.sh {report}"],
    ...["--test-dir", "t", "--test-glob", "*.check.sh"],
  ];
}

/** The whole-tree gate's verdict, off the `direct` step's record. */
export function gateOf(r: {
  run: { steps: { state: string; outcome?: { directVerify?: { verdict?: string; reason?: string } } }[] };
}): { verdict?: string; reason?: string } | undefined {
  return r.run.steps.find((s) => s.state === "direct")?.outcome?.directVerify;
}

/** What a run whose commands the base commit states writes into `.pi/work.json`. */
export const COMMITTED = {
  full: "sh t/all.sh",
  test: "sh {file}",
  roster: "sh t/suite.sh {report}",
  testDir: "t",
  testGlob: "*.check.sh",
};

/** The committed whole-tree roster the gate can colour: one test passed and one failed, at head and at the
 * base alike. An all-red roster is no colour at all (#2812), so the committed rows need this one. */
export const MIXED_ROSTER = "sh t/mixed.sh {report} {dir}";

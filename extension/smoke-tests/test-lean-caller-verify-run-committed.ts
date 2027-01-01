#!/usr/bin/env bun
/**
 * `work-lean` with the test commands the BASE COMMIT states, end to end (#2800, split out of
 * `test-lean-caller-verify-run.ts` by #2892): the same rig, the same project, and the rows whose
 * `.pi/work.json` the repository itself carries.
 *
 * The rows that need a real commit at the base — a committed `verify` block the gate reads through
 * `git show baseSha:.pi/work.json` — are the ones that cannot drop git scaffolding, and they are the
 * ones whose cost is that scaffolding. Splitting them out of the run file is what the per-test
 * ceiling asked for (#2892: 32-35 s on a loaded CI runner against a 30 s ceiling, deterministically);
 * every row still runs, in one of the two files, and the assert rows are unchanged in count.
 *
 * The project these rows run inside is `lib/lean-caller-verify-fixture.ts`, shared with the other
 * half: a committed row and an uncommitted row that judged different fixtures would not be the same
 * assertion under the same name.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  COMMITTED,
  MIXED_ROSTER,
  PROJECT,
  commands,
  gateOf,
} from "./lib/lean-caller-verify-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

// ── a command that ran nothing never colours the head ──────────────────────────────────────────────
for (const [label, over, why, fromCommit] of [
  ["a full tier that fails at head and base alike", { full: "sh t/no-such-file.sh" }, /verify\.full.*the caller's command/s],
  ["the same, silent", { full: "exit 3" }, /verify\.full.*the caller's command/s],
  ["a suite whose every test fails at head and base alike", { roster: "sh t/broken.sh {report}" }, /project roster: .*not one test passed/s],
  // The same all-red roster committed: #2812's rule, that a roster with no passing test never colours the head.
  ["the same, committed", { roster: "sh t/broken.sh {report}" }, /project roster: .*not one test of the project roster passed at head/s, true],
  ["a suite that names no test", { roster: "sh t/empty.sh {report}" }, /project roster: .*named no test/s],
  ["a suite that never starts", { roster: "sh t/no-such-file.sh {report}" }, /project roster: .*not readable/s],
] as [string, { full?: string; roster?: string }, RegExp, boolean?][]) {
  // A committed roster is read as the gate read it before the options existed; the caller's own text is what
  // the other rows change. The all-red roster is the one row's own text asks for; a committed row with no
  // roster of its own gets the judgeable one.
  const committed = fromCommit === true;
  const rig = await unpreparedRig({
    files: committed
      ? { ...PROJECT, ".pi/work.json": JSON.stringify({ version: 1, verify: { ...COMMITTED, roster: over.roster ?? MIXED_ROSTER } }) }
      : PROJECT,
  });
  const r = committed ? await rig.verb([String(ISSUE)]) : await rig.verb([String(ISSUE), ...commands(over)]);
  assert(
    r.code === 10 && gateOf(r)?.verdict === "unknown" && why.test(gateOf(r)?.reason ?? ""),
    `${label}: unknown, with the reason (${JSON.stringify(gateOf(r))} ${r.walk})`,
  );
}

// ── the report derived from the caller's own pytest is the caller's command too ───────────────────
{
  const rig = await unpreparedRig({ files: { ...PROJECT, "t/pytest": `for a; do case "$a" in --junitxml=*) printf '<testsuite><testcase classname="t.broken.sh" name="a"><error/></testcase></testsuite>' > "\${a#*=}";; esac; done\necho "FAILED a"\nexit 1\n` } });
  const r = await rig.verb([String(ISSUE), "--verify-test", "sh t/pytest {file}", "--test-dir", "t", "--test-glob", "*.check.sh"]);
  assert(
    gateOf(r)?.verdict === "unknown" && /not one test passed/.test(gateOf(r)?.reason ?? ""),
    `a derived suite whose every test fails: unknown (${JSON.stringify(gateOf(r))} ${JSON.stringify(r.issue.failure)})`,
  );
}

// ── a committed block, and what a caller's own flags do against it ────────────────────────────────
for (const over of [{ full: "sh t/no-such-file.sh" }, { roster: MIXED_ROSTER }] as { full?: string; roster?: string }[]) {
  // The same commands, committed: the gate reads them as it did before the options existed. The roster this
  // row commits reports one passing test beside its failing one, which is what lets the gate colour the head
  // at all (#2812), and the caller's ignored roster is the all-red one — so the colour the run answers with
  // is proof of WHICH roster the gate read.
  const verify = { ...COMMITTED, full: over.full ?? COMMITTED.full, roster: over.roster ?? MIXED_ROSTER };
  // An unclassified tier red cannot be excused without a failure name; a mixed roster still passes.
  const expected = over.full === undefined ? "green" : "red";
  const ignoredRoster = "sh t/broken.sh {report}";
  const rig = await unpreparedRig({ files: { ...PROJECT, ".pi/work.json": JSON.stringify({ version: 1, verify }) } });
  const plain = await rig.verb([String(ISSUE)]);
  assert(
    gateOf(plain)?.verdict === expected &&
      !("callerCommands" in plain.issue) &&
      (expected === "green" || String(gateOf(plain)?.reason).includes("base excuse refused")),
    `${JSON.stringify(over)} committed: the base command counts (${JSON.stringify(gateOf(plain))})`,
  );
  // And a caller's value that is ignored changes nothing, even when it is the same text.
  const again = await unpreparedRig({ files: { ...PROJECT, ".pi/work.json": JSON.stringify({ version: 1, verify }) } });
  const ignored = await again.verb([String(ISSUE), ...commands({ ...over, roster: ignoredRoster })]);
  assert(
    gateOf(ignored)?.verdict === expected &&
      (ignored.issue.callerCommands as { used?: string[] })?.used?.length === 0 &&
      ignored.said.split("--verify-full is ignored: the base commit states its own").length === 2 &&
      (expected === "green" || String(gateOf(ignored)?.reason).includes("base excuse refused")),
    `${JSON.stringify(over)} committed and given: the committed one counts (${JSON.stringify(gateOf(ignored))})`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());

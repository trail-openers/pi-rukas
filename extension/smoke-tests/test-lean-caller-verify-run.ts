#!/usr/bin/env bun
/**
 * `work-lean` with the caller's test commands, end to end, in a repository with no pi-rukas file (#2676,
 * #2800): the real verb, engine, handlers, git and forge adapter over `lib/lean-unprepared-rig.ts`. The
 * project's own scripts are plain shell files that write a JUnit report.
 */
import { ciDeps } from "../src/lean/ci-deps.ts";
import { inCallerVerify } from "../src/lean-caller-verify.ts";
import { createRun, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { BRANCH, ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();
const suite = (cases: string): string => `printf '<testsuite>${cases}</testsuite>' > "$1"\n`;
// The whole-tree roster for the committed rows: a script that runs two of the project's test scripts and joins
// their reports — one passing case and one failing one, red at head and at the base alike. A committed roster
// whose every test failed is no colour at all (#2812), so those rows need a roster the gate can judge.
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
const PROJECT = {
  "t/one.check.sh": "exit 0\n",
  "t/suite.sh": suite('<testcase name="a"/>'),
  "t/broken.sh": `${suite('<testcase name="a"><error/></testcase>')}echo "FAILED a"\nexit 1\n`,
  "t/pass.sh": `${suite('<testcase name="a"/>')}exit 0\n`,
  "t/fail.sh": `${suite('<testcase name="b"><error/></testcase>')}echo "FAILED b"\nexit 1\n`,
  "t/mixed.sh": `${MIXED}\n`,
  "t/empty.sh": suite(""),
  "t/all.sh": "echo ran >> \"$RIG_DIR/full\"\n",
};
const commands = (over: { full?: string; roster?: string } = {}): string[] => [
  ...["--verify-full", over.full ?? "sh t/all.sh"],
  ...["--verify-test", "sh {file}"],
  ...["--verify-roster", over.roster ?? "sh t/suite.sh {report}"],
  ...["--test-dir", "t", "--test-glob", "*.check.sh"],
];
const gateOf = (r: { run: { steps: { state: string; outcome?: { directVerify?: { verdict?: string; reason?: string } } }[] } }) =>
  r.run.steps.find((s) => s.state === "direct")?.outcome?.directVerify;
const COMMITTED = { full: "sh t/all.sh", test: "sh {file}", roster: "sh t/suite.sh {report}", testDir: "t", testGlob: "*.check.sh" };
/** The committed whole-tree roster the gate can colour: one test passed and one failed, at head and at the
 * base alike. An all-red roster is no colour at all (#2812), so the committed rows need this one. */
const MIXED_ROSTER = "sh t/mixed.sh {report} {dir}";

// ── prepared by the caller: the gate runs the commands and colours the head ────────────────────────
for (const forge of ["github", "gitlab"] as const)
  for (const extra of [[], ["--unprepared", "draft"]]) {
    const label = `${forge} ${extra.join(" ")}`;
    const rig = await unpreparedRig({ forge, files: PROJECT });
    const r = await rig.verb([String(ISSUE), ...commands(), ...extra]);
    const f = rig.forge.read();
    assert(
      r.code === 10 && r.walk === "ready:ok direct:delivered publish:ok review:done handback:done" && f.draft && !f.merged,
      `${label}: a reviewed draft (${r.code} ${r.walk} ${JSON.stringify(r.doc).slice(0, 600)})`,
    );
    assert(gateOf(r)?.verdict === "green", `${label}: the caller's commands graded the head (${JSON.stringify(gateOf(r))})`);
    assert(
      JSON.stringify(r.issue.callerCommands) ===
        JSON.stringify({ used: ["--verify-full", "--verify-test", "--verify-roster", "--test-dir", "--test-glob"], ignored: [] }),
      `${label}: the result says whose they are (${JSON.stringify(r.issue.callerCommands)})`,
    );
    assert(
      r.issue.localVerification === undefined && !`${f.prBody}${f.comments.join()}`.includes("Not verified locally"),
      `${label}: not an unprepared run`,
    );
    assert(rig.status() === "", `${label}: git status is clean (${rig.status()})`);
  }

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
for (const over of [{ full: "sh t/no-such-file.sh" }, { roster: MIXED_ROSTER }] as { full?: string; roster?: string }[]) {
  // The same commands, committed: the gate reads them as it did before the options existed. The roster this
  // row commits reports one passing test beside its failing one, which is what lets the gate colour the head
  // at all (#2812), and the caller's ignored roster is the all-red one — so the colour the run answers with
  // is proof of WHICH roster the gate read.
  const verify = { ...COMMITTED, full: over.full ?? COMMITTED.full, roster: over.roster ?? MIXED_ROSTER };
  const ignoredRoster = "sh t/broken.sh {report}";
  const rig = await unpreparedRig({ files: { ...PROJECT, ".pi/work.json": JSON.stringify({ version: 1, verify }) } });
  const plain = await rig.verb([String(ISSUE)]);
  assert(gateOf(plain)?.verdict === "green" && !("callerCommands" in plain.issue), `${JSON.stringify(over)} committed: as today (${JSON.stringify(gateOf(plain))})`);
  // And a caller's value that is ignored changes nothing, even when it is the same text.
  const again = await unpreparedRig({ files: { ...PROJECT, ".pi/work.json": JSON.stringify({ version: 1, verify }) } });
  const ignored = await again.verb([String(ISSUE), ...commands({ ...over, roster: ignoredRoster })]);
  assert(
    gateOf(ignored)?.verdict === "green" && (ignored.issue.callerCommands as { used?: string[] })?.used?.length === 0 &&
      ignored.said.split("--verify-full is ignored: the base commit states its own").length === 2,
    `${JSON.stringify(over)} committed and given: the committed one counts (${JSON.stringify(gateOf(ignored))})`,
  );
}

// ── the report derived from the caller's own pytest is the caller's command too ───────────────────
{
  const rig = await unpreparedRig({ files: { ...PROJECT, "t/pytest": `for a; do case "$a" in --junitxml=*) printf '<testsuite><testcase name="a"><error/></testcase></testsuite>' > "\${a#*=}";; esac; done\necho "FAILED a"\nexit 1\n` } });
  const r = await rig.verb([String(ISSUE), "--verify-test", "sh t/pytest {file}", "--test-dir", "t", "--test-glob", "*.check.sh"]);
  assert(
    gateOf(r)?.verdict === "unknown" && /not one test passed/.test(gateOf(r)?.reason ?? ""),
    `a derived suite whose every test fails: unknown (${JSON.stringify(gateOf(r))} ${JSON.stringify(r.issue.failure)})`,
  );
}

// ── a record in the checkout: only a run that took a step has commands of its own ─────────────────
{
  const block = { full: "exit 3", test: "sh {file}", roster: "sh t/suite.sh {report}", testDir: "t", testGlob: "*.check.sh" };
  const rig = await unpreparedRig({ files: PROJECT });
  const forge = (over: object) =>
    saveRun(rig.repoRoot, {
      ...createRun({ issue: ISSUE, version: "t", models: {}, baseSha: rig.baseSha, branch: "", directFirst: true, callerVerify: block }),
      ...over,
    } as never);
  forge({});
  const none = await rig.verb([String(ISSUE)]);
  assert(
    none.walk === "ready:setup" && !("callerVerify" in none.run) && !("callerCommands" in none.issue) && rig.prompts().length === 0,
    `a record no step ran, no option: its commands are not taken (${none.walk} ${JSON.stringify(none.issue.callerCommands)})`,
  );
  assert(/no step/.test(none.stderr), `and stderr says so (${none.stderr.slice(0, 400)})`);
  forge({});
  const given = await rig.verb([String(ISSUE), ...commands()]);
  assert(
    gateOf(given)?.verdict === "green" && given.run.callerVerify?.full === "sh t/all.sh",
    `the same record and options: the options are the run's (${JSON.stringify(gateOf(given))})`,
  );
}
{
  // A record of a started run keeps them. It cannot carry what decides which of them count.
  const block = { full: "exit 3", test: "sh {file}", roster: "sh t/suite.sh {report}", testDir: "t", testGlob: "*.check.sh" };
  const rig = await unpreparedRig({ files: PROJECT });
  const run = createRun({ issue: ISSUE, version: "t", models: {}, baseSha: rig.baseSha, branch: "", directFirst: true, callerVerify: block });
  const asked = { ...run, steps: [{ key: `${String(ISSUE)}:ready:0`, state: "ready", startedAt: 1 }] };
  saveRun(rig.repoRoot, { ...asked, callerVerify: { ...block, ignored: ["--verify-full"] } } as never);
  const forged = await rig.verb([String(ISSUE)]).catch((err: unknown) => ({ threw: String(err) }));
  assert(/callerVerify/.test(JSON.stringify(forged)) && rig.prompts().length === 0, `an ignored list in the record is refused at load (${JSON.stringify(forged).slice(0, 300)})`);
  saveRun(rig.repoRoot, asked as never);
  const wrong = await rig.verb([String(ISSUE), ...commands()]);
  assert(wrong.code === 40 && wrong.walk === "ready:pending" && rig.prompts().length === 0, `its first step not decided, and a start with commands of its own: the stored ones do not run (${wrong.code} ${wrong.walk})`);
  const r = await rig.verb([String(ISSUE)]);
  assert(gateOf(r)?.verdict === "unknown" && (r.issue.callerCommands as { used?: string[] })?.used?.length === 5, `a started run resumed without options keeps its own, guard included (${JSON.stringify(gateOf(r))})`);
}

// ── a resume keeps its own; a setup refusal gives way to a run that brings commands ────────────────
{
  const rig = await unpreparedRig({ files: PROJECT });
  const refused = await rig.verb([String(ISSUE)]);
  assert(refused.walk === "ready:setup", `no option: the setup refusal (${refused.walk})`);
  const typo = await rig.verb([String(ISSUE), ...commands({ full: "no-such-runner-x1 -v" })]);
  assert(
    typo.walk === "ready:setup" && /--verify-full cannot start/.test(String((typo.issue.failure as { message?: string })?.message)) &&
      (typo.issue.failure as { kind?: string })?.kind === "setup" && rig.prompts().length === 0 && rig.forge.read().comments.length === 0,
    `a program that is not there: setup, no model call (${JSON.stringify(typo.issue.failure)})`,
  );
  const first = await rig.verb([String(ISSUE), ...commands()]);
  assert(gateOf(first)?.verdict === "green", `then the right command starts fresh (${first.walk})`);
  const { result: _r, ...rest } = first.run;
  const [ready, direct] = rest.steps;
  saveRun(rig.repoRoot, {
    ...rest,
    state: "direct",
    counters: { ...rest.counters, draft: false, reviewDone: false },
    steps: [ready, { key: direct?.key, state: direct?.state, startedAt: direct?.startedAt }],
  } as never);
  git(rig.repoRoot, "push", "-q", "origin", `:refs/heads/${BRANCH}`);
  rig.forge.patch({ opened: false, prBody: undefined });
  const asked = rig.prompts().length;
  const other = await rig.verb([String(ISSUE), ...commands({ full: "exit 3" }), "--merge", "never"]);
  assert(
    other.code === 40 && JSON.stringify(other.doc.callerCommands) === JSON.stringify({ differ: ["--verify-full"] }) && rig.prompts().length === asked && rig.forge.read().opened === false,
    `a resume with another command: exit 40, nothing ran (${JSON.stringify(other.doc)})`,
  );
  assert(
    other.run.callerVerify?.full === "sh t/all.sh" && other.run.callerMerge === "never" && other.walk.endsWith("direct:pending"),
    `the record keeps its commands and its place, and takes --merge never all the same (${other.run.callerMerge} ${other.walk})`,
  );
  const resumed = await rig.verb([String(ISSUE), ...commands()]);
  assert(gateOf(resumed)?.verdict === "green", `the same commands: the run goes on (${resumed.walk} ${JSON.stringify(resumed.doc).slice(0, 300)})`);
}

// ── ci reads the same full tier on the frozen route ────────────────────────────────────────────────
{
  const rig = await unpreparedRig({ files: PROJECT });
  const at = { repoRoot: rig.repoRoot, baseSha: rig.baseSha };
  const load = () => ciDeps().loadConfig(at.repoRoot, at.baseSha);
  const given = await inCallerVerify({ ...at, caller: { full: "sh t/all.sh" } }, load);
  assert(given.verify.full === "sh t/all.sh" && (await load()).verify.full === undefined, "ci has the caller's full tier, and only in that run");
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());

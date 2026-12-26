#!/usr/bin/env bun
/**
 * The rules of the `attempts` direct mode (`src/lean-direct-attempts.ts`), on runs written by hand:
 * the split of a change, soundness, agreement, the pick, the ready verdict, the record's load rule and
 * the config key. No git, no child, no model: the rules read exit statuses and path lists only.
 */
import {
  type AttemptRuns,
  type AttemptsRecord,
  type Cell,
  attemptsField,
  attemptsProblem,
  judgeAttempts,
  readyVerdict,
  runnableTest,
  splitChanged,
} from "../src/lean-direct-attempts.ts";
import { readyFromLog, readyLines } from "../src/lean-direct-attempts-ready.ts";
import { validate } from "../src/lean/config.ts";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import type { Step } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

/** An attempt with a change whose tests are sound, and what they returned on the others' changes. */
const soundRuns = (n: number, on: Record<number, Cell>): AttemptRuns => ({
  n,
  ran: true,
  changed: true,
  own: "pass",
  atBase: "fail",
  on,
  tokens: 100 * n,
});
const record = (runs: AttemptRuns[], extra: Partial<AttemptsRecord> = {}): AttemptsRecord => {
  const j = judgeAttempts(runs);
  return {
    rows: j.rows,
    agreement: j.agreement,
    differing: 0,
    supportFiles: 0,
    ...(j.pick === undefined ? {} : { pick: j.pick }),
    personPaths: [],
    ...extra,
  };
};

// ── The split ────────────────────────────────────────────────────────────────
{
  const configured = runnableTest({ testDir: "tests", testGlob: "test_*.py" });
  const isTest = (rel: string): boolean => rel.startsWith("tests/");
  const split = splitChanged(
    ["src/a.py", "tests/test_a.py", "tests/helper.py", "tests/test_gone.py", "README.md"],
    {
      isTest,
      runs: configured,
      exists: (rel) => rel !== "tests/test_gone.py",
      baseExists: (rel) => rel !== "tests/new-helper.py",
    },
  );
  assert(split.other.join() === "src/a.py,README.md", "non-test paths are the change");
  assert(
    split.tests.join() === "tests/test_a.py,tests/helper.py,tests/test_gone.py",
    "every path under the test directory travels with the tests",
  );
  assert(
    split.run.join() === "tests/test_a.py",
    "only an existing file the test pattern names is run",
  );
  const byName = runnableTest({});
  assert(
    byName("pkg/test_x.py") && byName("src/x.test.ts") && byName("x_test.go"),
    "with no test location configured, a test-named file is run",
  );
  assert(
    !byName("tests/conftest.py") && !byName("src/contest.py") && !byName("tests/data.json"),
    "and a support file or a source file is not",
  );
}

// ── Soundness, agreement, the pick ───────────────────────────────────────────
{
  const j = judgeAttempts([
    soundRuns(1, { 2: "pass", 3: "pass" }),
    soundRuns(2, { 1: "pass", 3: "fail" }),
    soundRuns(3, { 1: "pass", 2: "pass" }),
  ]);
  assert(
    j.pick === 1 && j.agreement === "agreed",
    "agreement reached: attempt 1 passes both others",
  );
  const three = j.rows.find((r) => r.n === 3);
  assert(
    three?.passed === 1 && three.failed === 1,
    "attempt 3 passed one sound set and failed one",
  );
}
{
  const j = judgeAttempts([
    soundRuns(1, { 2: "pass", 3: "pass" }),
    soundRuns(2, { 1: "pass", 3: "pass" }),
    soundRuns(3, { 1: "pass", 2: "pass" }),
  ]);
  assert(j.pick === 1, "a tie goes to the lowest attempt number");
}
{
  const j = judgeAttempts([
    soundRuns(1, { 2: "fail", 3: "fail" }),
    soundRuns(2, { 1: "fail", 3: "pass" }),
    soundRuns(3, { 1: "fail", 2: "pass" }),
  ]);
  assert(j.pick === 2, "the pick passes the most sound sets, not the lowest number");
  assert(j.agreement === "disagreed", "a pick that fails a sound set of two others disagrees");
}
{
  // Attempt 2's tests also pass at the base: they prove nothing about the change.
  const j = judgeAttempts([
    soundRuns(1, { 2: "fail", 3: "pass" }),
    { n: 2, ran: true, changed: true, own: "pass", atBase: "pass", on: {}, tokens: 1 },
    soundRuns(3, { 1: "pass", 2: "fail" }),
  ]);
  assert(
    j.rows.find((r) => r.n === 2)?.sound === false,
    "a test set that also passes at the base is not sound",
  );
  assert(
    j.pick === 1 && j.agreement === "unknown",
    "and with it gone attempt 1 has one other sound set, which is not agreement",
  );
  assert(
    readyVerdict({
      record: record([...[soundRuns(1, { 2: "pass" })], soundRuns(2, { 1: "pass" })]),
      gate: "green",
      ci: "green",
    }).verdict === "could not verify",
    "only one other sound test set: could not verify",
  );
}
{
  const j = judgeAttempts([
    soundRuns(1, { 3: "pass" }),
    { n: 2, ran: true, changed: false, on: {}, tokens: 7 },
    soundRuns(3, { 1: "pass" }),
  ]);
  const two = j.rows.find((r) => r.n === 2);
  assert(
    two?.changed === false && two.sound === false && two.passed === 0,
    "an attempt without a change is neither sound nor scored",
  );
  assert(j.pick === 1, "and is never the pick");
  const errored = judgeAttempts([
    soundRuns(1, { 2: "fail", 3: "fail" }),
    soundRuns(2, { 1: "error", 3: "fail" }),
    soundRuns(3, { 1: "pass", 2: "fail" }),
  ]);
  assert(
    errored.pick === 1 && errored.agreement === "unknown",
    "a run that observed nothing is neither a pass nor a failure",
  );
}

// ── The verdict ──────────────────────────────────────────────────────────────
const agreed = [
  soundRuns(1, { 2: "pass", 3: "pass" }),
  soundRuns(2, { 1: "pass", 3: "pass" }),
  soundRuns(3, { 1: "pass", 2: "pass" }),
];
{
  const yes = readyVerdict({ record: record(agreed), gate: "green", ci: "green" });
  assert(yes.verdict === "yes" && yes.reasons.length === 1, "every part ran and passed: yes");
  const empty = record([1, 2, 3].map((n) => ({ n, ran: true, changed: false, on: {}, tokens: 0 })));
  const no = readyVerdict({ record: empty, gate: "green", ci: "green" });
  assert(
    no.verdict === "no" && no.reasons.join() === "no attempt left a change",
    "all attempts empty: no",
  );
  const died = record(
    [1, 2, 3].map((n) => ({ n, ran: n !== 2, changed: false, on: {}, tokens: 0 })),
  );
  const notRun = readyVerdict({ record: died, gate: "green", ci: "green" });
  assert(
    notRun.verdict === "could not verify" &&
      notRun.reasons.join() === "1 of 3 sessions could not run,no attempt left a change",
    "a session that could not run is not proof of an empty change",
  );
  assert(
    readyLines({ ...notRun, record: died }).some((l) =>
      l.startsWith("- attempt 2: session could not run"),
    ),
    "the printed row names a session that could not run",
  );
  const gateFile = readyVerdict({
    record: record(agreed, { personPaths: [".github/workflows/ci.yml"] }),
    gate: "green",
    ci: "green",
  });
  assert(
    gateFile.verdict === "no" && gateFile.reasons[0]?.includes(".github/workflows/ci.yml") === true,
    "a changed gate file never gives yes, and the reason names it",
  );
  for (const [name, facts] of [
    ["CI did not run", { gate: "green" }],
    ["the gate could not grade", { gate: "unknown", ci: "green" }],
    ["the gate did not run", { ci: "green" }],
  ] as const)
    assert(
      readyVerdict({ record: record(agreed), ...facts }).verdict === "could not verify",
      `${name}: could not verify`,
    );
  assert(
    readyVerdict({ record: record(agreed, { personPaths: undefined }), gate: "green", ci: "green" })
      .verdict === "could not verify",
    "unread paths: could not verify",
  );
  const differs = readyVerdict({
    record: record(agreed, { differing: 1, differs: [] }),
    gate: "green",
    ci: "green",
  });
  assert(
    differs.verdict === "could not verify" && differs.reasons.some((r) => r.includes("1 path")),
    "the difference COUNT blocks yes even when no path can be printed",
  );
  const editedBase = readyVerdict({
    record: record(agreed),
    gate: "green",
    ci: "green",
    baseVersionRed: 2,
  });
  assert(
    editedBase.verdict === "could not verify" &&
      editedBase.reasons.includes(
        "the change edits 2 existing test file(s) whose version at the base fails at the head",
      ),
    "an edited test's red base version is unknown, never yes",
  );
  assert(
    readyVerdict({ record: record(agreed), gate: "red", ci: "green" }).verdict === "no" &&
      readyVerdict({ record: record(agreed), gate: "green", ci: "red" }).verdict === "no",
    "a broken project test or a red CI: no",
  );
  // No field of the facts holds a model's words: every combination that is not all-pass is not yes.
  let yesCount = 0;
  for (const gate of ["green", "red", "unknown", undefined] as const)
    for (const ci of ["green", "red", undefined] as const)
      for (const agreement of ["agreed", "disagreed", "unknown"] as const)
        for (const personPaths of [[], ["AGENTS.md"], undefined])
          if (
            readyVerdict({
              record: { ...record(agreed), agreement, personPaths },
              ...(gate === undefined ? {} : { gate }),
              ...(ci === undefined ? {} : { ci }),
            }).verdict === "yes"
          )
            yesCount++;
  assert(yesCount === 1, `exactly one combination of the facts is yes (got ${String(yesCount)})`);
}

// ── The record on a run's log ────────────────────────────────────────────────
{
  const rec = record(agreed);
  assert(attemptsProblem(rec) === undefined, "a judged record loads");
  assert(
    attemptsProblem({ ...rec, pick: 9 }) !== undefined &&
      attemptsProblem({ ...rec, agreement: "yes" }) !== undefined &&
      attemptsProblem({ ...rec, personPaths: ["a\nb"] }) !== undefined &&
      attemptsProblem({ ...rec, differing: -1 }) !== undefined &&
      attemptsProblem({ ...rec, rows: rec.rows.map((r) => ({ ...r, ran: undefined })) }) !==
        undefined,
    "a bad pick, agreement, path, difference count or ran flag is refused",
  );
  const rebuilt = attemptsField({
    attempts: { ...rec, differing: 2, differs: ["a.txt"], dropped: ["old.txt"] },
  }).attempts;
  assert(
    rebuilt?.differing === 2 &&
      rebuilt.differs?.join() === "a.txt" &&
      rebuilt.rows.every((r) => typeof r.ran === "boolean") &&
      !("dropped" in rebuilt),
    "the loader rebuilds ran and the authoritative difference count",
  );
  assert(
    outcomeProblem({ kind: "ok", attempts: rec }, "publish")?.includes("direct") === true,
    "only a direct step may record attempts",
  );
  const step = (state: Step["state"], outcome: Step["outcome"]): Step => ({
    key: `1:${state}:0`,
    state,
    startedAt: 0,
    outcome,
  });
  const head = "a".repeat(40);
  const direct = step("direct", {
    kind: "delivered",
    directHead: head,
    attempts: rec,
    directVerify: { verdict: "green", verifiedHead: head, reason: "ok" },
  });
  assert(
    readyFromLog([step("direct", { kind: "delivered" })]) === undefined,
    "another run has no verdict",
  );
  assert(
    readyFromLog([direct])?.verdict === "could not verify",
    "before CI ran the log's verdict is could not verify",
  );
  const done = readyFromLog([direct, step("ci", { kind: "green" })]);
  assert(done?.verdict === "yes", "and yes once CI is green on the log");
  const editedDirect = step("direct", {
    kind: "delivered",
    directHead: head,
    attempts: rec,
    directVerify: {
      verdict: "green",
      verifiedHead: head,
      reason: "ok",
      roster: { total: 1, failed: 0, baseVersionRed: 1, editedFiles: ["tests/a.py"] },
    },
  });
  const editedDone = readyFromLog([editedDirect, step("ci", { kind: "green" })]);
  assert(
    editedDone?.verdict === "could not verify" &&
      editedDone.reasons.includes(
        "the change edits 1 existing test file(s) whose version at the base fails at the head",
      ),
    "the log carries the roster's edited-base red count into the verdict",
  );
  const lines = done === undefined ? [] : readyLines(done);
  assert(
    lines[0] === "Ready: yes" &&
      lines.some((l) =>
        l.startsWith(
          "- attempt 1 (published): test set sound, passed 2, failed 0, 100 output tokens",
        ),
      ),
    "the printed lines carry the verdict and each attempt's results",
  );
  const inertLines = readyLines({
    verdict: "no",
    reasons: ["a person has to merge a change to src/@someone/x.ts and a#123.md"],
    record: rec,
  });
  assert(
    inertLines.some((l) => l.includes("src/＠someone/x.ts") && l.includes("a＃123.md")) &&
      !inertLines.some((l) => l.includes("@someone") || l.includes("#123")),
    "published reasons cannot contain a live mention or issue reference",
  );
}

// ── The config key ───────────────────────────────────────────────────────────
{
  assert(
    validate({ version: 1, lean: { direct: "attempts" } }) === undefined,
    "lean.direct: attempts loads",
  );
  assert(validate({ version: 1, lean: {} }) === undefined, "and the key is optional");
  assert(
    validate({ version: 1, lean: { direct: "attempt" } })?.includes("lean.direct") === true,
    "a misspelled mode is refused at load, naming the key",
  );
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-direct-attempts checks passed.");

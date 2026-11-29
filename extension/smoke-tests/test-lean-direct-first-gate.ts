/**
 * smoke-tests/test-lean-direct-first-gate — the rows that put the direct gate's PRODUCTION legs in
 * the box, over a real project suite the harness seeds and real child edits that break it.
 *
 * Split out of the on-arm file so each file stays under the repository's 500-line cap: the rows here
 * are the ones that let a leg of `lean-direct-verify.ts` decide, and they are the slow ones — the
 * roster leg runs the project's whole suite twice. The sibling
 * `test-lean-direct-first-on-arm.ts` keeps the rows where the gate is scripted and the step's own
 * bookkeeping is under test, and shares its fixtures with this file through `lib/lean-direct-*`.
 *
 * The invariant these rows hold: the gate is a judge over the project's own tests, never a fixture
 * that agrees in advance, and a child cannot grade itself by editing the suite it is graded against.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import {
  PROJECT_SUITE,
  SOURCE_WRITE,
  suiteFilesOf,
} from "./lib/lean-direct-rows.ts";

/** The switch, set once for the whole file: these are the ON-arm cases. */
const ON: Record<string, string | undefined> = {
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
};
/** The on arm with the project roster ON: a row that grades a child over the project's OWN suite
 *  needs the leg that runs it, which every other row turns off so a roster cannot decide. */
const ON_ROSTER: Record<string, string | undefined> = {
  ...ON,
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1",
};
const SUITE_TEST = "tests/retry_test.ts";

// (e2) The direct gate is a real JUDGE over the project's OWN suite, not a fixture that always
// agrees. Two readings, both from the production legs of `lean-direct-verify.ts` over real scripts
// the harness puts on the base commit: a passing project suite is recorded GREEN against the commit
// the fold made, and the record names what it ran rather than asserting a verdict; and the same
// child's edit that breaks a test the project already had cannot ride the direct step at all —
// the source-only fold reverts it, so the gate is never asked to judge a child's tampering with
// the suite it is graded by.
const suiteGate = await withEnv(ON_ROSTER, () =>
  runDirectCase({
    turns: [{ writes: SOURCE_WRITE }],
    directFirst: true,
    telemetryGate: { verify: PROJECT_SUITE, testDir: "tests" },
    suiteFiles: suiteFilesOf(SUITE_TEST),
  }),
);
{
  const oc = suiteGate.result.run.steps.find((s) => s.state === "direct")?.outcome;
  assert.equal(oc?.kind, "delivered", "a project whose own suite passes delivers the head");
  assert.equal(
    oc?.directVerify?.verdict,
    "green",
    `(e2) the project's own suite, run by the gate's own legs, judges the head green (got ${String(
      oc?.directVerify?.verdict,
    )}: ${String(oc?.directVerify?.reason).slice(0, 160)})`,
  );
  assert.equal(
    oc?.directVerify?.verifiedHead,
    oc?.directHead,
    "(e2) the verdict is stamped on the commit the fold made",
  );
  console.log("  ✓ (e2) the direct gate runs the project's own suite and stamps the verdict");
}
{
  // The same child, one line of sabotage into the project's own suite. The suite is a file the
  // BASE commit carries and the child did not create, so the fold has nothing of the child's to
  // keep there: the edit is reverted, the delivered head's tree holds the base's own bytes, and the
  // gate is never asked to grade a suite somebody tampered with on the way in.
  const sabotaged = await withEnv(ON_ROSTER, () =>
    runDirectCase({
      turns: [
        {
          writes: {
            ...SOURCE_WRITE,
            [SUITE_TEST]: "#!/bin/sh\necho 'the suite was red here' 1>&2\nexit 3\n",
          },
        },
      ],
      directFirst: true,
      telemetryGate: { verify: PROJECT_SUITE, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
  );
  assert.match(
    readFileSync(`${sabotaged.wt}/${SUITE_TEST}`, "utf8"),
    /exit 0/,
    "(e2) a child's rewrite of the project's own test is REVERTED by the fold — the delivered tree holds the base's bytes, not the tampering",
  );
  assert.equal(
    sabotaged.result.run.steps.find((s) => s.state === "direct")?.outcome?.kind,
    "delivered",
    "(e2) reverting the tampering still delivers the source the child wrote",
  );
  console.log("  ✓ (e2) a child's edit to the project's own test is reverted, never graded");
}

// ---------------------------------------------------------------------------
// (f) the mode is a creation-time fact, and a resume keeps it.
const untagged = await withEnv(ON, () => runDirectCase({ turns: [{ writes: SOURCE_WRITE }] }));
{
  const run = untagged.result.run;
  assert.equal(
    run.steps.some((s) => s.state === "direct"),
    false,
    "a record with no stamp does not visit direct, whatever the environment says",
  );
  assert.equal(
    run.steps.some((s) => s.state === "specify"),
    true,
    "an un-stamped run goes straight to specify",
  );
  assert.equal(
    "directFirst" in untagged.stateFile,
    false,
    "the off arm's record holds no stamp key",
  );
  console.log("  ✓ (f) the stamp, not the environment, decides the route");
}

// ---------------------------------------------------------------------------
// (i) A resumed run never repeats a direct attempt, and a crashed one re-runs it exactly once.
// The record is built by DRIVING the engine and then cutting the log, never by hand-writing rows:
// the fold decides where a resume starts, so a hand-built array would only prove the array.
{
  // A decided `direct` row, followed by the steps that came after it, is a completed attempt.
  const first = await withEnv(ON, () =>
    runDirectCase({ turns: [{ writes: SOURCE_WRITE }], directFirst: true }),
  );
  assert.equal(
    first.result.run.steps.filter((s) => s.state === "direct").length,
    1,
    "(i) the first visit made its one attempt",
  );
  const resumed = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      resumeFrom: first,
      freshRecord: true,
    }),
  );
  assert.equal(
    resumed.result.run.steps.filter((s) => s.state === "direct" && s.outcome !== undefined)
      .length,
    1,
    "(i) a resume over a decided direct row adds no second attempt",
  );
  // The run the FIRST visit recorded is the resume's record: a second attempt would have billed a
  // round the purse already spent, and the table's own counter is what refuses it.
  assert.equal(
    resumed.stateFile.buildAttempts,
    undefined,
    "(i) the resumed record is the first visit's, unchanged",
  );

  // The crashed visit: the engine wrote the `direct` row ahead and died before its outcome, so the
  // purse is already spent and the log's newest row is `ready`. The fold must answer "this visit is
  // owed" and re-run the child ONCE — a run that skipped it would deliver nothing, and a run that
  // re-ran it every visit would spend a purse the table already billed.
  const crashed = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      resumeFrom: first,
      crash: { buildAttempts: 1, draft: false },
    }),
  );
  const decided = crashed.result.run.steps.filter(
    (s) => s.state === "direct" && s.outcome !== undefined,
  );
  assert.equal(decided.length, 1, "(i) the crashed visit's direct step re-ran once");
  assert.equal(
    crashed.prompts.length,
    1,
    "(i) the re-run bought exactly one child, not two",
  );
  assert.equal(
    decided[0]?.outcome?.kind,
    "delivered",
    "(i) the re-run delivered the work its child wrote",
  );
  console.log("  ✓ (i) a resume never repeats a direct attempt; a crash re-runs it once");
}

// ---------------------------------------------------------------------------
// (j) A throw and a kill of the direct CHILD both fall through to specify, with the dispatched
// step sequence asserted. A child that died is not a verdict on the work, and it is not a handback.
{
  const threw = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ dies: { errorStop: "provider refused" } }],
      directFirst: true,
      // The roster is unconditional (#2657 retired its switch), so the frozen route's `land` needs
      // the project's own suite to exist: a case that walks the whole sequence seeds it, as the
      // rows above do.
      telemetryGate: { verify: PROJECT_SUITE, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
  );
  const seq = threw.result.run.steps.map((s) => s.state).join(" ");
  assert.equal(
    threw.result.run.steps.find((s) => s.state === "direct")?.outcome?.kind,
    "fell-through",
    "(j) a child that threw is a fall-through, not a handback",
  );
  assert.equal(
    seq,
    "ready direct specify build challenge verify publish review ci land",
    "(j) the throw took the frozen route, in order",
  );

  const killed = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ dies: { killCause: "timeout" } }],
      directFirst: true,
      // The same unconditional-roster seeding as the throw row above: `land` asks the record for a
      // roster now that its switch is retired, so a row that walks the whole route seeds a suite.
      telemetryGate: { verify: PROJECT_SUITE, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
  );
  assert.equal(
    killed.result.run.steps.find((s) => s.state === "direct")?.outcome?.kind,
    "fell-through",
    "(j) a child killed with nothing on the tree is a fall-through too",
  );
  assert.equal(
    killed.result.run.steps.map((s) => s.state).join(" "),
    "ready direct specify build challenge verify publish review ci land",
    "(j) the kill took the same route, and no handback step ran",
  );
  assert.equal(
    killed.result.run.steps.some((s) => s.state === "handback"),
    false,
    "(mutation guard) a killed direct child must never reach the throw-to-handback arm",
  );
  console.log("  ✓ (j) a thrown and a killed direct child both fall through to specify");
}

console.log("All lean direct-first gate checks passed.");

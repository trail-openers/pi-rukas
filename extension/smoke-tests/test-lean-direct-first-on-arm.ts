/**
 * test-lean-direct-first-on-arm — what the direct attempt does when the mode is on.
 *
 * The switch is read once at creation and stamped on the run (`lean-direct-first-switch.ts`), the
 * table routes `ready + ok` to `direct` and bills the round (`machine.ts`), and the step dispatches
 * one plain seat, folds under the source-only rule, asks its own gate for telemetry, and answers
 * `delivered` or `fell-through`. Each case below drives the REAL engine over a real temp repo and
 * worktree (`lib/lean-direct-on-arm.ts`), with the model faked at the dispatch seam and the fold,
 * the git and the publish step left real — a case whose fold was stubbed would only prove the stub.
 *
 * The cases, and the claim each one can only make at this level:
 *
 *   (a) a fold that kept a source file DELIVERS: the run's newest `direct` row is `delivered`, names
 *       the commit, carries its telemetry, and the run reached `review` with `draft` set. The child
 *       is billed as a build round, because a developer went on the wire.
 *   (b) a fold that kept NOTHING falls through to `specify` — the route the run took before this
 *       step existed — with the reason the step gave, and it bought exactly one child.
 *   (h) a child that wrote ONLY tests falls through too, and the branch holds no test file: the
 *       source-only rule is enforced by the fold, not asked of the model.
 *   (d) a child that died mid-flight with work on the tree still DELIVERS. A refusal by the child is
 *       not a judgement about the work, and `review` is where the work is judged.
 *   (e) the telemetry gate's refusals never cost the head: with the project roster refusing to
 *       build, the delivered head stands, the record names why, and the run went to `review` with no
 *       build round bought.
 *   (f) the mode is a creation-time fact: a run whose record holds no stamp does not visit `direct`
 *       whatever the environment says, and a resumed run walks the route it began under.
 *   (g) the child's brief is the direct brief: no frozen-test section, no `report_blocked` valve, and
 *       the criteria text from the shared renderer.
 *   (h) a ceiling that stops the child re-buys it at most once, and never past the purse the table
 *       billed.
 */
import assert from "node:assert";
import { execp } from "../src/exec.ts";
import { DIRECT_VERIFY_REASON_CAP } from "../src/lean-direct-fields.ts";
import { loadRun } from "../src/lean/state.ts";
import { exitCodeFor } from "../src/lean/machine.ts";
import { withEnv } from "./lib/env-scope.ts";
import { loadWorkConfig as productionLoadConfig } from "../src/lean/config.ts";
import { onGitEnv } from "./lib/lean-direct-on-arm.ts";
import {
  ON_FROZEN_REL,
  ON_ISSUE,
  listTree,
  runDirectCase,
} from "./lib/lean-direct-on-arm.ts";
import { ON_SPEC_BODY } from "./lib/lean-direct-on-arm.ts";

/** The states the run walked, in order — the shape a row is read for. */
function runStepsOf(c: { result: { run: { steps: { state: string }[] } } }): string[] {
  return c.result.run.steps.map((s) => s.state);
}

/** The switch, set once for the whole file: these are the ON-arm cases. */
const ON: Record<string, string | undefined> = {
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
};
/** The on arm with the project roster ON: the row that grades a child over the project's OWN suite
 *  needs the leg that runs it, which every other row here turns off so a roster cannot decide. */
const ON_ROSTER: Record<string, string | undefined> = {
  ...ON,
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1",
};
/** A child's answer that means "I built the thing": one new source file, one edited. */
const SOURCE_WRITE = {
  "src/retry.ts": "export const retry = () => 2;\n",
  "src/backoff.ts": "export const backoff = (n: number) => n * 2;\n",
};

/**
 * The direct gate's deps with the project's suite refusing to be read: the roster's report command
 * fails, which is the refusal shape the hardened gate produces for a base it cannot provision or a
 * report it cannot match. Every other call goes to the real git, so the gate still reads a real tree
 * at a real commit — the case drives the gate, it does not replace it.
 */
function refusalTelemetry(): unknown {
  return {
    exec: async (cmd: string, o?: Record<string, unknown>) => {
      if (cmd !== "git") throw new Error("the project suite report could not be read");
      const r = await execp(cmd, o as never);
      return { stdout: r?.stdout ?? "", stderr: r?.stderr ?? "" };
    },
    loadConfig: async () => ({ verify: { roster: "sh -c 'exit 1'" } }),
    fetchIssueBody: async () => ON_SPEC_BODY,
  };
}

// ---------------------------------------------------------------------------
// (a) a fold that kept a source file delivers, and the run goes to review.
const delivered = await withEnv(ON, () =>
  runDirectCase({ turns: [{ writes: SOURCE_WRITE }], directFirst: true }),
);
{
  const run = delivered.result.run;
  const direct = run.steps.filter((s) => s.state === "direct" && s.outcome !== undefined);
  assert.equal(direct.length, 1, "the on arm made exactly one direct attempt");
  assert.equal(direct[0]?.outcome?.kind, "delivered", "a kept source file is a delivery");
  assert.equal(
    typeof direct[0]?.outcome?.directHead,
    "string",
    "a delivered row must name the commit it delivered",
  );
  assert.equal(
    direct[0]?.outcome?.directHead,
    delivered.head,
    "the row names the commit the branch actually holds",
  );
  assert.ok(
    direct[0]?.outcome?.dispatches?.length === 1,
    "the attempt carries the dispatch row it paid for",
  );
  assert.equal(
    run.steps.find((s) => s.state === "specify") === undefined,
    true,
    "a delivered head must not have gone through specify",
  );
  // `review` is the first verdict the head is judged by, and the PR went out as a draft because no
  // gate has read the code yet.
  assert.equal(
    run.steps.some((s) => s.state === "review" && s.outcome?.kind === "done"),
    true,
    "the delivered head reached review",
  );
  assert.equal(run.counters.draft, true, "a head no gate judged ships as a draft");
  // The round was PAID for: the table bills a dispatch, and this one dispatched a developer.
  assert.equal(
    run.counters.buildAttempts,
    1,
    "the direct attempt is billed as the build round it is",
  );
  // The telemetry rode on the step, and did not become a gate's certificate.
  const oc = direct[0]?.outcome as Record<string, unknown> | undefined;
  assert.ok(oc?.directVerify !== undefined, "the direct step records its own gate's reading");
  assert.equal(
    oc?.verifiedHead,
    undefined,
    "(mutation guard) the direct step must NOT claim verify's certificate",
  );
  // (e) THE HARDENED GATE'S REFUSAL CANNOT COST THE HEAD. The roster is the gate that most often
  // declines to grade (an un-provisioned base, a report it cannot read, a tier line it cannot
  // match), and the direct path must answer every one of those with disclosure rather than a build
  // round or a discarded head. With the roster ON and the fixture project carrying no runner that
  // can produce a report, the real gate refuses; the head still ships.
  console.log("  ✓ (a) delivered head reaches review, billed, with telemetry");
}

// (e) A refusal from the hardened roster gate is telemetry, not a verdict: the head is delivered,
// the reason is named on the record, and no builder was billed a second time to answer it.
{
  const refused = await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1" },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        // The gate's own exec, with one answer standing in for the project's unreadable suite: the
        // roster's report command exits non-zero, which is the refusal shape the hardened gate
        // produces for a base it cannot provision or a report it cannot read. Every other git call
        // goes to the real git, so the gate still reads a real tree at a real commit.
        telemetry: refusalTelemetry(),
      }),
  );
  const run = refused.result.run;
  const oc = run.steps.find((s) => s.state === "direct")?.outcome;
  assert.equal(
    oc?.kind,
    "delivered",
    "a roster refusal must not cost a delivered head its delivery",
  );
  const tele = oc?.directVerify as
    | { verdict?: string; reason?: string; verifiedHead?: string }
    | undefined;
  assert.ok(tele !== undefined, "the refusal is recorded as telemetry on the direct step");
  assert.equal(
    tele?.verdict,
    "unknown",
    "a gate that declined to grade reports `unknown`, never a colour it did not earn",
  );
  assert.match(
    String(tele?.reason ?? ""),
    /project roster|roster/,
    "the telemetry names the leg that refused, in its own words",
  );
  assert.ok(
    /^[0-9a-f]{40}$/.test(String(tele?.verifiedHead ?? "")),
    "the telemetry still names the commit it looked at",
  );
  // And the route: review, not a build round, not a handback, and no second child bought.
  assert.equal(
    run.steps.some((s) => s.state === "review"),
    true,
    "a refused direct verify still routes to review",
  );
  assert.equal(
    run.steps.some((s) => s.state === "build"),
    false,
    "(mutation guard) a direct-verify refusal must not route a build round",
  );
  assert.equal(
    run.steps.some((s) => s.state === "handback"),
    false,
    "(mutation guard) a direct-verify refusal must not hand the run back",
  );
  assert.equal(refused.prompts.length, 1, "the refusal bought no second child");
  assert.equal(
    run.counters.buildAttempts,
    1,
    "(mutation guard) the refusal billed no extra build round",
  );
  console.log(
    "  ✓ (e) a roster refusal on a delivered head is telemetry, and the run still reviews",
  );
}

// ---------------------------------------------------------------------------
// (h) a fold that kept NOTHING falls through, whether it kept tests or nothing at all — the
// source-only rule is what makes a delivered head mean "a developer went on the wire", and a
// branch that holds only test bytes must not carry them into the review either.
for (const [name, writes] of [
  ["a test file and a fixture", { [ON_FROZEN_REL]: "describe('retry', () => {});\n", "tests/extra.test.ts": "x\n" }],
  ["one test file", { "tests/only.test.ts": "test('x', () => {});\n" }],
] as const) {
  const testsOnly = await withEnv(ON, () =>
    runDirectCase({ turns: [{ writes }], directFirst: true }),
  );
  const run = testsOnly.result.run;
  const direct = run.steps.find((s) => s.state === "direct")?.outcome;
  assert.equal(
    direct?.kind,
    "fell-through",
    `(h) a child that kept only tests over ${name} keeps no source`,
  );
  assert.match(
    String(direct?.reason ?? ""),
    /no source change/,
    `(h) the ${name} fall-through names the source-only rule`,
  );
  // The rule is enforced, not requested: the reverted paths are on the fold's account and the
  // branch's tree holds none of them.
  const shown = JSON.stringify(direct ?? {});
  for (const file of Object.keys(writes))
    assert.doesNotMatch(
      shown,
      new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `(h) ${file} must not reach the delivered head over ${name}`,
    );
  const kept = await listTree(testsOnly.wt);
  for (const file of Object.keys(writes))
    assert.equal(
      kept.includes(file),
      false,
      `(h) the branch holds no ${file} after the revert over ${name}`,
    );
  console.log(`  ✓ (h) a test-only child falls through and its files never land (${name})`);
}

// ---------------------------------------------------------------------------
// (b) a fold that kept nothing falls through to specify, having bought one child.
const fell = await withEnv(ON, () =>
  runDirectCase({ turns: [{ emptyAnswer: true }], directFirst: true }),
);
{
  const run = fell.result.run;
  const direct = run.steps.find((s) => s.state === "direct" && s.outcome !== undefined);
  assert.equal(direct?.outcome?.kind, "fell-through", "nothing kept is a fall-through");
  assert.match(
    String(direct?.outcome?.reason ?? ""),
    /no source change/,
    "the reason names the case",
  );
  assert.equal(fell.prompts.length, 1, "a fall-through buys one child, not two");
  assert.equal(
    run.steps.some((s) => s.state === "specify" && s.outcome?.kind === "ok"),
    true,
    "the run takes the route it took before this step existed",
  );
  // Two rounds were paid for and both are honest: the direct attempt the table billed on its entry
  // edge, and the build the spec route earns. A fall-through is not a refund.
  assert.equal(
    run.counters.buildAttempts,
    2,
    "the bought attempt and the build that followed are both billed",
  );
  console.log("  ✓ (b) an empty attempt falls through to specify");
}

// ---------------------------------------------------------------------------
// (d) a child that died mid-flight with work on the tree still delivers.
const died = await withEnv(ON, () =>
  runDirectCase({
    turns: [{ writes: SOURCE_WRITE, dies: { killCause: "timeout" } }],
    directFirst: true,
  }),
);
{
  const run = died.result.run;
  assert.equal(
    run.steps.find((s) => s.state === "direct")?.outcome?.kind,
    "delivered",
    "a child that died with work on the tree still delivers: the fold keeps what it can",
  );
  assert.equal(
    run.steps.some((s) => s.state === "review"),
    true,
    "the delivered head goes to the reviewer, who is the first to judge it",
  );
  console.log("  ✓ (d) a mid-flight death delivers the work it wrote");
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// (e2) The direct gate is a real JUDGE over the project's OWN suite, not a fixture that always
// agrees. Two readings, both from the production legs of `lean-direct-verify.ts` over real scripts
// the harness puts on the base commit: a passing project suite is recorded GREEN against the commit
// the fold made, and the record names what it ran rather than asserting a verdict; and the same
// child's edit that breaks a test the project already had cannot ride the direct step at all —
// the source-only fold reverts it, so the gate is never asked to judge a child's tampering with
// the suite it is graded by.
const suite = "tests/retry_test.ts";
/** The project's suite, as its own `.pi/work.json` describes it: a tier that runs the tree's runner,
 *  and the per-test report command the roster reads. The scripts themselves are seeded by the
 *  harness and left PASSING — nothing here scripts a verdict. */
const PROJECT_SUITE = {
  fast: "./run-all.sh",
  testDir: "tests",
  testGlob: "*_test.ts",
  roster: "bash ./run-all.sh {dir} {report}",
};
const suiteGate = await withEnv(ON_ROSTER, () =>
  runDirectCase({
    turns: [{ writes: SOURCE_WRITE }],
    directFirst: true,
    telemetryGate: { verify: PROJECT_SUITE, testDir: "tests" },
    suiteFiles: [suite, "run-all.sh"],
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
            [suite]: "#!/bin/sh\necho 'the suite was red here' 1>&2\nexit 3\n",
          },
        },
      ],
      directFirst: true,
      telemetryGate: { verify: PROJECT_SUITE, testDir: "tests" },
      suiteFiles: [suite, "run-all.sh"],
    }),
  );
  const {readFileSync} = await import("node:fs");
  assert.match(
    readFileSync(sabotaged.wt + "/tests/retry_test.ts", "utf8"),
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
// (g) the brief is the direct brief.
{
  const prompt = delivered.prompts[0] ?? "";
  assert.ok(prompt.length > 0, "the step dispatched a prompt");
  assert.doesNotMatch(prompt, /frozen/i, "the direct seat is never told about frozen tests");
  assert.doesNotMatch(prompt, /report_blocked/, "the direct seat gets no oracle-defeat valve");
  assert.match(prompt, /Do not add or edit any test file/, "the source-only rule is in the brief");
  assert.match(
    prompt,
    /retries a transient failure twice/,
    "the criteria ride in the brief verbatim",
  );
  assert.match(prompt, /already checked out/, "the seat is told where it works");
  assert.match(prompt, /Do not commit/, "the fold commits, not the seat");
  console.log("  ✓ (g) the direct brief names no oracle and no report valve");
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
    runDirectCase({ turns: [{ dies: { killCause: "timeout" } }], directFirst: true }),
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

// ---------------------------------------------------------------------------
// (k) A review that THROWS over a delivered direct head hands that head back, recorded. The
// review-incomplete machinery only records a head over a DECIDED green verify, and a direct run has
// no `verify` row at all — so the smallest change that keeps the bytes is the one the design names:
// the delivered direct row's own gate answers the question that reader asks.
{
  const reviewThrew = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      stepThrows: "review",
      scripted: { handback: { kind: "done", posted: true } },
    }),
  );
  const run = reviewThrew.result.run;
  assert.equal(
    run.state,
    "handed-back",
    "(k) a review throw over a delivered head ends the run handed back",
  );
  assert.equal(exitCodeFor(run.state), 10, "(k) and the run exits 10");
  const hb = run.steps.find((s) => s.state === "handback")?.outcome;
  assert.equal(
    typeof hb?.shippedHead,
    "string",
    "(k) the handback must RECORD the delivered head, not discard it",
  );
  assert.equal(
    hb?.shippedHead,
    run.steps.find((s) => s.state === "direct")?.outcome?.directHead,
    "(k) the head recorded is the head the direct fold made",
  );
  assert.equal(
    hb?.shippedVerified,
    false,
    "(k) no gate of this run certified those bytes, so the record says so",
  );
  console.log("  ✓ (k) a review throw over a delivered direct head records the head at exit 10");
}

// ---------------------------------------------------------------------------
// (l) A leg whose own words run to thousands of characters cannot write a record the loader
// refuses. `directVerifyProblem` — reached from `loadRun` through `assertRunFile` — refuses a reason
// over `DIRECT_VERIFY_REASON_CAP`, and a state file it refuses ends the run with NO handback AFTER
// its PR was opened. So the producer clips at that cap. The flood is a real gate outcome over a real
// committed `.pi/work.json`: the project's own tier command, red at the head's commit and green at
// the base's, so the gate records the tier's OWN words (`runTier`: the command, its exit, and the
// output's tail) and those words run to thousands of characters. This is the row the mutant trips:
// with the producer's clip removed the reason is 4,540 characters and the engine's own reader refuses
// the file the run wrote.
{
  // A tier command a real project would write, with a long literal in it: what the leg records is
  // `verify.<name> exited <code>: <cmd>` plus the output's tail, so the command's own length is the
  // flood's floor.
  const loudTier = `sh -c ${JSON.stringify("printf x; exit 4")} # ${"d".repeat(2200)}`;
  const floodCase = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      telemetryGate: { verify: { fast: loudTier } },
      baseTierGreen: true,
      telemetry: {
        exec: (cmd: string, o?: Record<string, unknown>) =>
          cmd === "git"
            ? execp(cmd, { ...(o ?? {}), env: onGitEnv() })
            : execp(cmd, (o ?? {}) as never),
        loadConfig: (root: string, base: string) =>
          productionLoadConfig(execp as never, root, base),
        fetchIssueBody: async () => ON_SPEC_BODY,
      },
    }),
  );
  const oc = floodCase.result.run.steps.find((s) => s.state === "direct")?.outcome;
  const reason = String(oc?.directVerify?.reason ?? "");
  assert.equal(oc?.kind, "delivered", "(l) a tier red at the head still delivers the head");
  assert.equal(
    reason.length <= DIRECT_VERIFY_REASON_CAP,
    true,
    `(l) the producer's reason fits the cap its loader enforces (${String(reason.length)})`,
  );
  assert.ok(
    reason.length > DIRECT_VERIFY_REASON_CAP - 200,
    `(l) the reason really carries the tier's words up to the cap (${String(reason.length)})`,
  );
  assert.match(
    reason,
    /verify\.fast/,
    "(l) the clipped reason still names the leg that judged the work",
  );
  // The record as the NEXT visit reads it: the engine's own reader, over the file the engine wrote.
  const reloaded = loadRun(floodCase.repoRoot, ON_ISSUE);
  assert.ok(reloaded !== undefined, "(l) the state file the run wrote reloads through loadRun");
  const row = reloaded?.steps.find((s) => s.state === "direct");
  assert.equal(row?.outcome?.kind, "delivered", "(l) the loaded record is the delivered one");
  assert.equal(
    typeof row?.outcome?.directVerify?.reason,
    "string",
    "(l) the telemetry rides on the reloaded record",
  );
  assert.equal(
    floodCase.result.run.steps.some((s) => s.state === "review"),
    true,
    "(l) a tier's long red still leaves the run routed to review",
  );
  console.log(
    `  ✓ (l) a ${String(loudTier.length)}-char tier is clipped to the cap and reloads (${String(
      reason.length,
    )} chars)`,
  );
}

console.log("All lean direct-first on-arm checks passed.");

#!/usr/bin/env bun
/**
 * test-lean-direct-test-round-visit — the `direct` visit of the run's one test round, its route and its
 * record.
 *
 *  - (ROUTE) a review that bought the round goes to `direct` as a build round; with no build attempt
 *    left it hands back, never to `ci`, since its PR was not marked ready;
 *  - (TESTS) a round that adds a test only keeps it: the head moves, the gate runs, and the visit
 *    records its start and end and both heads;
 *  - (SOURCE) a round that changes product code is dropped: no gate runs, the worktree is back at the
 *    ready head, the delivered head is that head with its earlier gate, and the record says why;
 *  - (RED) a round whose gate stays red is dropped the same way;
 *  - (EMPTY) a round that leaves no commit is dropped, with the head where it was;
 *  - (RECORD) the visit's field is the `direct` step's own, and the review's are the review's.
 */
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { directRepairVisit, runDirectRepair } from "../src/lean-direct-repair.ts";
import { TEST_ROUND_RULE } from "../src/lean-direct-test-round.ts";
import { MAX_BUILD_ATTEMPTS, next } from "../src/lean/machine.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import type { Outcome } from "../src/lean/state.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  SWITCH,
  directStep,
  publishStep,
  repairRepo,
  routingRun,
  spec,
} from "./lib/lean-repair-fixture.ts";
import { git, result } from "./lib/lean-review-fixtures.ts";

const PLANT = {
  ...{
    criterion: "AC1",
    text: "the helper works",
    before: "unseen" as const,
    why: "no test went red",
  },
  ...{ file: "src.ts", old: "value = 2", new: "value = 0", probeFile: "src.ts", probe: "probe" },
};
const bought = (): Outcome =>
  ({
    kind: "done",
    directCertificate: { causes: [] },
    directTestRound: [
      { ...PLANT, part: "a value of two" },
      { ...PLANT, part: "a value that is not zero" },
    ],
  }) as unknown as Outcome;

process.env[SWITCH] = "1";

// (ROUTE)
{
  const to = next(routingRun([directStep(), publishStep()]), bought());
  assert.equal(to.state, "direct");
  assert.equal(to.counters.buildAttempts, 2);
  assert.equal(to.counters.reviewDone, false);
  const out = next(routingRun([directStep(), publishStep()], MAX_BUILD_ATTEMPTS), bought());
  assert.equal(out.state, "handback");
  console.log("✓ (ROUTE) a bought round is a build round to direct; with none left it hands back");
}

type Child = (wt: string, n: number) => void;
/** Where the project's tests are, so the gate can list them and the round's paths are classed. */
const TESTS = { testDir: "tests", testGlob: "*.test.ts", roster: "sh tests/run.sh {report} {dir}" };
const SUITE = {
  "tests/base.test.ts": "// the project's suite\n",
  "tests/run.sh":
    'printf \'<testsuite><testcase classname="base" name="a"/></testsuite>\' > "$1"\n',
};
const RED = "! test -e tests/red.test.ts";

async function visit(child: Child, redGate = false) {
  const made = repairRepo(SUITE);
  const { ctx, deps, wt, delivered } = made;
  const review = ctx.steps[1];
  if (review !== undefined) review.outcome = bought();
  let clock = 1_000;
  ctx.now = () => {
    clock += 1_000;
    return clock;
  };
  const prompts: string[] = [];
  let gates = 0;
  const verifyDeps = deps.verifyDeps;
  if (verifyDeps !== undefined) {
    const load = verifyDeps.loadConfig;
    deps.verifyDeps = {
      ...verifyDeps,
      loadConfig: async (root) => {
        gates++;
        const config = await load(root);
        const verify = { ...config.verify, ...TESTS };
        return { ...config, verify: redGate ? { ...verify, fast: RED } : verify };
      },
    };
  }
  const configure = deps.configure;
  deps.configure = async () => {
    const cfg = await configure();
    return { ...cfg, verify: { ...cfg.verify, ...TESTS } };
  };
  deps.dispatch = async (s) => {
    prompts.push(s.prompt);
    child(s.cwd as string, prompts.length);
    return result({ role: "developer", text: "done" });
  };
  const seen = directRepairVisit(ctx.steps, ctx.stepKey);
  assert(seen?.testRound === true, "the visit is the test round");
  const outcome = await runDirectRepair(ctx, deps, seen, { spec, body: "" });
  return { ...made, outcome, prompts, gates, head: git(wt, "rev-parse", "HEAD"), delivered };
}

// (TESTS)
{
  const v = await visit((wt) => put(wt, "tests/value.test.ts", "// two\n"));
  try {
    const ran = v.outcome.directTestRoundRan;
    assert.notEqual(v.head, v.delivered, JSON.stringify(v.outcome));
    assert.equal(v.outcome.directHead, v.head);
    assert.equal(v.outcome.directVerify?.verifiedHead, v.head);
    assert.equal(ran?.from, v.delivered);
    assert.equal(ran?.head, v.head);
    assert.equal(ran?.dropped, undefined);
    assert(ran !== undefined && ran.startedAt < ran.endedAt, "the round's start and end are kept");
    assert(v.prompts[0]?.includes(TEST_ROUND_RULE) && v.prompts[0].includes("a value of two"));
    assert(!v.prompts[0]?.includes("## Proven findings"));
    console.log("✓ (TESTS) a round that adds a test only keeps it, gated, with its times");
  } finally {
    rmSync(v.repoRoot, { recursive: true, force: true });
  }
}

// (SOURCE) (RED) (EMPTY)
const drops: [string, Child, boolean, RegExp][] = [
  [
    "SOURCE",
    (wt) => {
      put(wt, "tests/value.test.ts", "// two\n");
      put(wt, "src.ts", "export const value = 3;\n");
    },
    false,
    /^the test round changed src\.ts, which is not a test$/,
  ],
  [
    "RED",
    (wt) => put(wt, "tests/red.test.ts", "// red\n"),
    true,
    /^the test round's gate was red \(/,
  ],
  ["EMPTY", () => {}, false, /^the test round left no new commit$/],
];
for (const [tag, child, red, why] of drops) {
  const v = await visit(child, red);
  try {
    const ran = v.outcome.directTestRoundRan;
    assert.equal(v.head, v.delivered, `(${tag}) the worktree is back at the ready head`);
    assert.equal(git(v.wt, "status", "--porcelain"), "", `(${tag}) and clean`);
    assert.equal(v.outcome.kind, "delivered");
    assert.equal(v.outcome.directHead, v.delivered);
    assert.deepEqual(v.outcome.directVerify, v.ctx.steps[0]?.outcome?.directVerify);
    assert.equal(v.outcome.childEnded, false);
    assert.match(ran?.dropped ?? "", why, `(${tag}) ${JSON.stringify(ran)}`);
    assert.equal(ran?.from, v.delivered);
    assert.equal(ran?.head, v.delivered);
    if (tag === "SOURCE") assert.equal(v.gates, 0, "(SOURCE) no gate is spent on a dropped round");
    console.log(
      `✓ (${tag}) the round is dropped, the head back at the ready head: ${ran?.dropped}`,
    );
  } finally {
    rmSync(v.repoRoot, { recursive: true, force: true });
  }
}

// (RECORD)
{
  const ran = {
    startedAt: 1,
    endedAt: 2,
    from: "a".repeat(40),
    head: "b".repeat(40),
    dropped: "x",
  };
  const direct = { kind: "delivered", directHead: "b".repeat(40), directTestRoundRan: ran };
  assert.equal(outcomeProblem(direct, "direct"), undefined);
  assert.deepEqual(buildOutcome(direct, "direct").directTestRoundRan, ran);
  assert.match(
    outcomeProblem({ kind: "done", directTestRoundRan: ran }, "review") ?? "",
    /directTestRoundRan is only recorded by a direct/,
  );
  assert.match(
    outcomeProblem({ kind: "delivered", directTestRound: bought().directTestRound }, "direct") ??
      "",
    /directTestRound is only recorded by a review/,
  );
  // A break too long to keep is left out whole, never cut: its part stays, and it cannot be laid again.
  const long = { ...bought(), directTestRound: [{ ...PLANT, part: "p", old: "x".repeat(8_001) }] };
  const kept = buildOutcome(long, "review").directTestRound?.[0];
  assert(
    kept !== undefined && kept.part === "p" && kept.old === undefined && kept.file === undefined,
  );
  console.log(
    "✓ (RECORD) each round field is its own step's, and a break is kept whole or not at all",
  );
}

process.exit(0);

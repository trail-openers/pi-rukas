/**
 * smoke-tests/test-lean-direct-repair-deadline — a proof repair is not started when it cannot finish
 * before the run's deadline (#3425).
 *
 *  - (SHORT) the deadline leaves less than the last gate's wall time plus the review's reserve: no repair
 *    is asked for, and the review's rules stay those of its count: its HIGH finding red at the base too
 *    still holds the head, the reason says why, and the run hands back; so does a regression;
 *  - (BAND) the deadline leaves more than the gate's wall plus the reserve, but after the repair child
 *    the repair's gate gets only its share of what is above the review's stop line, and that share is
 *    under the last gate's wall: no repair, the run hands back;
 *  - (FIX ROUND) the repair's gate fits, and a fix round (#3463) that would not: the repair goes ahead,
 *    since the repair visit asks about its fix round when one is due;
 *  - (FIRST CHILD) on the first review the build's first child is not the repair child's measure: the
 *    finisher's row is, and a long first child does not refuse a repair that fits; a lone row, and the
 *    rows of a visit that continued an interrupted one, are counted whole;
 *  - (ADOPTED) an adopted run is not asked: its review's rules and reason stay its own;
 *  - (OWNER) only a review step may carry the no repair line;
 *  - (FLOOR) no child time recorded: the repair child is counted at the floor;
 *  - (CUT) the last gate was cut, so its legs understate the suite: no repair, however much time is left;
 *  - (CLEAN) a clean certificate buys no repair, so its reason says nothing about one;
 *  - (ROOM) enough time left: the repair is asked for and the run goes back to `direct`, as before;
 *  - (NO WALL) a gate that recorded no leg: routing as before, however short the deadline;
 *  - (ZERO WALL) a fix round after a gate whose legs add to no time follows the same no-room rule as
 *    one with no leg;
 *  - (HANDBACK) the no repair line reaches the handback comment, through a save and a load.
 */

import {
  REPAIR_CHILD_FLOOR_MS,
  fixRoundOutOfTime,
  gateWallMs,
  repairChildMs,
  repairChildRows,
  repairOutOfTime,
  reviewOutOfTime,
} from "../src/lean-direct-repair-room.ts";
import { directReviewCause } from "../src/lean-direct-review-switch.ts";
import { execp } from "../src/exec.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import { next } from "../src/lean/machine.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { REVIEW_DEADLINE_RESERVE_MS } from "../src/lean/review-bound.ts";
import { TEST_ONLY, gated } from "./lib/lean-direct-certificate-run-rig.ts";
import { A_FINDING, N_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  REGRESSION_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, stepGitEnv } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const N = { "proof-checks/n.sh": NEW_BEHAVIOUR_CHECK };
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const LAND = { PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" };
const deps = {
  fetchIssueBody: async () => TEST_ONLY,
  loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
  readyPr: async () => ({ isDraft: false }) as never,
};

const MIN = 60_000;
/** 20 minutes above the handoff allowance: the review itself runs, a 30-minute gate does not fit. */
const DEADLINE_MS = handoffAllowanceMs() + 20 * MIN;
/** The stop line of the review: the handoff allowance plus the review's reserve. */
const STOP_MS = handoffAllowanceMs() + REVIEW_DEADLINE_RESERVE_MS;
/** A direct step whose first child took 40 minutes and whose finisher took one. */
const ONE_MINUTE_CHILD = [
  { role: "developer", ms: 40 * MIN, ok: true, usage: {} },
  { role: "developer", ms: MIN, ok: true, usage: {} },
  { role: "proof-reviewer", ms: 90 * MIN, ok: true, usage: {} },
];

interface Row {
  checks?: Record<string, string>;
  finding?: string;
  /** Time the deadline leaves; DEADLINE_MS by default. */
  left?: number;
  /** The direct step's child rows; none by default. */
  dispatches?: object[];
  /** More of the gate's record. */
  gate?: object;
}

async function reviewWith(legSeconds: Record<string, number> | undefined, o: Row = {}) {
  const { checks = N, finding = N_FINDING, left = DEADLINE_MS } = o;
  const r = await direct(
    reviewer(checks, `${finding}\nREVIEW: DONE`),
    deps,
    () => {},
    (ctx) => {
      gated({ ...(legSeconds === undefined ? {} : { legSeconds }), ...o.gate })(ctx);
      const oc = ctx.steps.find((s) => s.state === "direct")?.outcome;
      if (oc !== undefined && o.dispatches !== undefined) oc.dispatches = o.dispatches as never;
      // The PR that `publish` recorded: the one a review with no repair to buy marks ready.
      const published = ctx.steps.findLast((s) => s.state === "publish")?.outcome;
      if (published === undefined) throw new Error("the rig's log holds no publish");
      published.prUrl = "https://github.com/o/r/pull/42";
      ctx.run.deadlineMs = 1 + left;
      ctx.run.counters.buildAttempts = 1;
      ctx.run.state = "review";
    },
    LAND,
  );
  const outcome = r.outcome;
  let route = "none";
  if (outcome !== undefined) {
    const prior = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
    try {
      const run = {
        issue: 7,
        state: "review",
        counters: { buildAttempts: 1, reviewDone: false },
        steps: [
          {
            key: "7:direct:0",
            state: "direct",
            startedAt: 1,
            outcome: { kind: "delivered", directHead: r.head },
          },
        ],
      } as never;
      route = next(run, outcome).state;
    } finally {
      if (prior === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
      else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = prior;
    }
  }
  return { r, outcome, route, said: outcome?.reason ?? r.threw?.message ?? "" };
}

// (SHORT) a 30-minute gate, 20 minutes left above the allowance: no repair.
{
  const { outcome, route, said } = await reviewWith({ roster: 30 * 60, rosterHead: 30 * 60 });
  assert(
    outcome?.proofBlocking === undefined &&
      route === "handback" &&
      said.includes("no repair: the cycle deadline leaves 28 min;") &&
      said.includes("under the last gate's 30 min") &&
      outcome?.directNoRepair === said.slice(said.indexOf("no repair")) &&
      outcome?.directCertificate?.review.blocking === 1,
    `(SHORT) a repair that cannot finish is not started, and the finding still holds the head (${route}: ${said})`,
  );
}

// (SHORT) a regression still holds the head: no repair, the run hands back with it listed.
{
  const { outcome, route, said } = await reviewWith(
    { roster: 30 * 60 },
    { checks: A, finding: A_FINDING },
  );
  assert(
    outcome?.proofBlocking === undefined &&
      route === "handback" &&
      said.includes("no repair: the cycle deadline") &&
      outcome?.directCertificate?.review.blocking === 1,
    `(SHORT) a held head that cannot be repaired in time is handed back (${route}: ${said})`,
  );
}

// (BAND) a 10-minute gate, a 1-minute child, and 38 minutes left: more than the gate's wall plus the stop
// line (33), but the repair's gate would get only ceil((38 - 1 - 23) / 2) = 7 minutes of it.
{
  const left = 38 * MIN;
  const { outcome, route, said } = await reviewWith(
    { roster: 10 * 60 },
    { left, dispatches: ONE_MINUTE_CHILD },
  );
  assert(
    left >= 10 * MIN + STOP_MS &&
      left < 2 * 10 * MIN + STOP_MS &&
      outcome?.proofBlocking === undefined &&
      route === "handback" &&
      said.includes("after a repair child of about 1 min its gate would get 7 min") &&
      said.includes("under the last gate's 10 min"),
    `(BAND) a repair whose gate would be cut at its share is not started (${route}: ${said})`,
  );
}

// (FIX ROUND) the same gate with 45 minutes left: its share is 11 minutes. A fix round's gate would start
// after it and a second one-minute child and get only ceil((45 - 23 - 12) / 2) = 5, but the repair is not
// refused over a fix round it may not need.
{
  const { outcome, route, said } = await reviewWith(
    { roster: 10 * 60 },
    { left: 45 * MIN, dispatches: ONE_MINUTE_CHILD },
  );
  assert(
    outcome?.proofBlocking?.length === 1 && route === "direct" && !said.includes("no repair"),
    `(FIX ROUND) a repair whose own gate fits goes ahead (${route}: ${said})`,
  );
}

// (BAND) the same gate with 56 minutes left: the repair is asked for. (FIRST CHILD) The build's first
// child took 40 minutes: counted as the repair child, the gate's share would be ceil((56 - 23 - 40) / 2)
// < 0, so the finisher's minute is what is counted.
{
  const { outcome, route, said } = await reviewWith(
    { roster: 10 * 60 },
    { left: 56 * MIN, dispatches: ONE_MINUTE_CHILD },
  );
  assert(
    outcome?.proofBlocking?.length === 1 && route === "direct" && !said.includes("no repair"),
    `(BAND) a repair whose gate and fix round fit in their shares goes ahead (${route}: ${said})`,
  );
}

// (FLOOR) no child recorded a time: the repair child is counted at the floor, and the same one-minute
// gate that fits after a one-minute child does not fit after it.
{
  const { outcome, route, said } = await reviewWith({ roster: 60 }, { left: 28 * MIN });
  assert(
    outcome?.proofBlocking === undefined &&
      route === "handback" &&
      said.includes(`after a repair child of about ${String(REPAIR_CHILD_FLOOR_MS / MIN)} min`),
    `(FLOOR) with no recorded child the floor is counted (${route}: ${said})`,
  );
}

// (CUT) a gate that was cut, with two hours left: its one recorded minute understates the suite, so the
// room answers no. The certificate already withholds a cut gate under a cause no repair is bought on, so
// the review buys none either way and its reason stays its own.
{
  const ctx = (left: number) => ({ run: { deadlineMs: 1 + left }, now: () => 1 }) as never;
  const cutGate = { legSeconds: { roster: 60 }, wallCut: true };
  const cutByReason = {
    legSeconds: { roster: 60 },
    reason:
      "the cycle deadline, less the handoff allowance, was reached before this leg could finish",
  };
  assert(
    repairOutOfTime(ctx(120 * MIN), cutGate, MIN)?.startsWith(
      "no repair: the last gate was cut before it finished",
    ) === true &&
      repairOutOfTime(ctx(120 * MIN), cutByReason, MIN)?.startsWith(
        "no repair: the last gate was cut",
      ) === true &&
      repairOutOfTime(ctx(120 * MIN), { legSeconds: { roster: 60 } }, MIN) === undefined,
    "(CUT) a cut gate leaves no room for a repair, however much time is left",
  );
  const { outcome, route, said } = await reviewWith(
    { roster: 60 },
    { left: 120 * MIN, dispatches: ONE_MINUTE_CHILD, gate: { wallCut: true } },
  );
  assert(
    outcome?.proofBlocking === undefined &&
      route !== "direct" &&
      outcome?.directCertificate?.causes.includes("gate-cut") === true &&
      !said.includes("no repair"),
    `(CUT) a review over a cut gate buys no repair (${route}: ${said})`,
  );
}

// (CLEAN) no finding, a gate that cannot fit: the certificate buys no repair, so the reason names none.
{
  const { outcome, said } = await reviewWith({ roster: 30 * 60 }, { checks: {}, finding: "" });
  assert(
    outcome !== undefined &&
      outcome.proofBlocking === undefined &&
      outcome.directCertificate?.causes.length === 0 &&
      !said.includes("no repair"),
    `(CLEAN) a clean certificate's reason says nothing about a repair (${said})`,
  );
}

// (ROOM) a one-minute gate and its fix round after one-minute children fit: the repair is asked for.
{
  const { outcome, route, said } = await reviewWith(
    { roster: 60 },
    { left: 30 * MIN, dispatches: ONE_MINUTE_CHILD },
  );
  assert(
    outcome?.proofBlocking?.length === 1 && route === "direct" && !said.includes("no repair"),
    `(ROOM) with time left the run goes back to direct for a repair (${route}: ${said})`,
  );
}

// (NO WALL) no gate figure: today's routing, however short the deadline.
{
  const { outcome, route, said } = await reviewWith(undefined);
  assert(
    outcome?.proofBlocking?.length === 1 && route === "direct" && !said.includes("no repair"),
    `(NO WALL) a gate with no recorded wall keeps today's routing (${route}: ${said})`,
  );
}

// (ADOPTED) an adopted head brings no direct step: the review runs the gate itself, and each run of the
// suite moves the clock on by five minutes. The repair route never takes an adopted run, so the deadline is
// not asked, and the finding holds the head by the review's own rules.
{
  let clock = 1;
  const exec: typeof execp = async (cmd, o) => {
    const out = await execp(cmd, { ...(o ?? {}), env: { ...stepGitEnv(), ...(o?.env ?? {}) } });
    if (`${cmd} ${(o?.argv ?? []).join(" ")}`.includes("green-suite/run.sh")) clock += 5 * MIN;
    return out;
  };
  const r = await direct(
    reviewer(N, `${N_FINDING}\nREVIEW: DONE`),
    { ...deps, exec },
    () => {},
    (ctx) => {
      const delivered = ctx.steps.findIndex((s) => s.state === "direct");
      const adoptedHead = ctx.steps[delivered]?.outcome?.directHead;
      ctx.steps.splice(delivered, 1, {
        key: "7:ready:0",
        state: "ready",
        startedAt: 0,
        outcome: { kind: "adopted", adoptedHead },
      });
      const published = ctx.steps.findLast((s) => s.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
      ctx.run.deadlineMs = 1 + 30 * MIN + handoffAllowanceMs();
      ctx.run.counters.buildAttempts = 1;
      ctx.now = () => clock;
    },
    LAND,
  );
  const said = r.outcome?.reason ?? r.threw?.message ?? "";
  assert(
    clock > 1 &&
      r.outcome?.directNoRepair === undefined &&
      !said.includes("no repair") &&
      r.outcome?.directCertificate?.review.blocking === 1,
    `(ADOPTED) an adopted run's review is not asked about a repair (${String((clock - 1) / MIN)} min of gate: ${said})`,
  );
}

// (ADOPTED) the room itself: an adopted run whose log keeps a direct step that delivered nothing, after a
// 25-minute gate, with 20 minutes left. Only the guard keeps that gate from being asked; the same log with
// the step delivered, and no adoption, is a direct run, and its gate leaves no room.
{
  const gate = { verdict: "red", reason: "red", legSeconds: { fast: 25 * 60 } };
  const at = (kind: string, adopted: boolean) =>
    ({
      steps: [
        ...(adopted ? [{ key: "7:ready:0", state: "ready", outcome: { kind: "adopted" } }] : []),
        { key: "7:direct:0", state: "direct", outcome: { kind, directVerify: gate } },
      ],
      run: { deadlineMs: 1 + 20 * MIN, counters: { buildAttempts: 1 } },
      now: () => 1,
    }) as never;
  assert(
    reviewOutOfTime(at("fell-through", true)) === undefined &&
      reviewOutOfTime(at("delivered", false))?.startsWith("no repair") === true,
    "(ADOPTED) the room asks a direct run's gate, never an adopted run's",
  );
}

// (NO WALL) a fix round after a gate that recorded no leg: refused, and said, only when the deadline leaves
// nothing above the reserve kept for publish and the review after the fix-round child (#3502).
{
  const at = (left: number) => ({ run: { deadlineMs: 1 + left }, now: () => 1 }) as never;
  assert(
    fixRoundOutOfTime(at(10 * MIN), {}, MIN)?.startsWith(
      "no fix round: the cycle deadline leaves 10 min, none of it above",
    ) === true &&
      fixRoundOutOfTime(at(19 * MIN), {}, 10 * MIN)?.startsWith(
        "no fix round: the cycle deadline leaves 19 min, none of it above",
      ) === true &&
      fixRoundOutOfTime(at(STOP_MS + MIN), {}, MIN) === undefined &&
      fixRoundOutOfTime({ run: {}, now: () => 1 } as never, {}, MIN) === undefined,
    "(NO WALL) a fix round with no gate figure is refused when its child would consume the room, and says so",
  );
}

// (ZERO WALL) a gate whose legs add to no time gives no wall either: the reserve after the fix-round child
// decides, not a wall of 0 that any share would hold.
{
  const at = (left: number) => ({ run: { deadlineMs: 1 + left }, now: () => 1 }) as never;
  assert(
    fixRoundOutOfTime(at(10 * MIN), { fast: 0 }, MIN)?.startsWith(
      "no fix round: the cycle deadline leaves 10 min, none of it above",
    ) === true &&
      fixRoundOutOfTime(at(19 * MIN), { fast: 0 }, 10 * MIN)?.startsWith(
        "no fix round: the cycle deadline leaves 19 min, none of it above",
      ) === true &&
      fixRoundOutOfTime(at(STOP_MS + MIN), { fast: 0 }, MIN) === undefined,
    "(ZERO WALL) a fix round after a gate of no time is refused when its child would consume the room, and says so",
  );
}

// The gate's wall is its legs; the roster's part figures are inside its own.
assert(
  gateWallMs({ roster: 90, rosterHead: 60, rosterBase: 30, full: 10 }) === 100_000 &&
    gateWallMs({}) === undefined &&
    gateWallMs({ rosterHead: 5 }) === undefined &&
    gateWallMs(undefined) === undefined &&
    gateWallMs({ roster: -1 }) === undefined,
  "the gate's wall sums its legs and ignores the roster's part figures",
);
// The child's time is the longest developer row; reviewers and bad rows do not count. On the first review
// the build's first child is left out, and with nothing else recorded the floor is counted.
assert(
  repairChildMs(ONE_MINUTE_CHILD) === 40 * MIN &&
    repairChildMs(ONE_MINUTE_CHILD, true) === MIN &&
    repairChildMs([{ role: "developer", ms: 40 * MIN }], true) === 40 * MIN &&
    repairChildMs([
      { role: "developer", ms: 3 * MIN },
      { role: "developer", ms: 5 * MIN },
      { role: "developer", ms: -1 },
    ]) ===
      5 * MIN &&
    repairChildMs([]) === REPAIR_CHILD_FLOOR_MS &&
    repairChildMs(undefined) === REPAIR_CHILD_FLOOR_MS,
  "the repair child's time is the longest finisher or repair row, a lone row whole, else the floor",
);
// The rows are the build's own until a review was decided before the newest direct step.
{
  const step = (state: string, n: number, dispatches?: object[]) =>
    ({
      key: `7:${state}:${String(n)}`,
      state,
      startedAt: n,
      outcome: { kind: "done", ...(dispatches === undefined ? {} : { dispatches }) },
    }) as never;
  const repairRows = [{ role: "developer", ms: 2 * MIN }];
  const first = repairChildRows([step("direct", 0, ONE_MINUTE_CHILD), step("publish", 0)]);
  const later = repairChildRows([
    step("direct", 0, ONE_MINUTE_CHILD),
    step("publish", 0),
    step("review", 0),
    step("direct", 1, repairRows),
  ]);
  assert(
    first.firstReview && first.dispatches === ONE_MINUTE_CHILD && !later.firstReview,
    "the first review reads the build's rows, a later one the repair's",
  );
  assert(later.dispatches === repairRows, "a later review reads the newest direct step's rows");
  // A visit that continued an interrupted one ran no first child: its rows lead with the finisher's.
  const resumed = step("direct", 0, ONE_MINUTE_CHILD);
  (resumed as { outcome: Record<string, unknown> }).outcome.directResumed = true;
  const loaded = buildOutcome({ ...(resumed as { outcome: object }).outcome }, "direct");
  assert(
    !repairChildRows([{ ...(resumed as object), outcome: loaded } as never, step("publish", 0)])
      .firstReview,
    "(FIRST CHILD) the rows of a resumed visit, through a load, lead with no first child",
  );
}

// (OWNER) the no repair line is the review's alone; a step that did not decide it is refused on load.
assert(
  outcomeProblem({ kind: "done", directNoRepair: "no repair" }, "review") === undefined &&
    outcomeProblem({ kind: "delivered", directNoRepair: "no repair" }, "direct") !== undefined &&
    outcomeProblem({ kind: "posted", directNoRepair: "no repair" }, "handback") !== undefined,
  "(OWNER) only a review step carries directNoRepair",
);

// (HANDBACK) the no repair line reaches the handback comment, after the record is saved and loaded.
{
  const { r, outcome } = await reviewWith({ roster: 30 * 60 }, { checks: A, finding: A_FINDING });
  const saved = JSON.parse(JSON.stringify(outcome ?? {})) as Record<string, unknown>;
  const steps = [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: { kind: "delivered", directHead: r.head },
    },
    { key: "7:review:0", state: "review", startedAt: 2, outcome: buildOutcome(saved, "review") },
  ] as never;
  const prior = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  let cause: string | undefined;
  try {
    cause = directReviewCause(steps);
  } finally {
    if (prior === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = prior;
  }
  assert(
    cause?.includes("review's certificate withholds the direct head") === true &&
      cause.includes("; no repair: the cycle deadline leaves 28 min;") &&
      cause.includes("under the last gate's 30 min"),
    `(HANDBACK) the handback names why no repair was started (${String(cause)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-repair-deadline");

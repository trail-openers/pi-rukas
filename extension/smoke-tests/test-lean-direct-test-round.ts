#!/usr/bin/env bun
import type { PartRow } from "../src/lean-direct-parts-record.ts";
import type { PartPlant } from "../src/lean-direct-parts.ts";
/**
 * test-lean-direct-test-round — the run's one test round, as the review step decides it and reports it.
 *
 * One review of a two criterion issue whose reviewer breaks one part of each criterion, under a clean
 * certificate with the land switch on:
 *
 *  - (TWO) both parts unseen, with room: the review buys the round. Nothing is posted and the PR is not
 *    marked ready; the outcome carries both breaks with their verdict before the round, and routes to
 *    `direct` as a build round;
 *  - (ONE) one part unseen: no round, and the part is listed as before;
 *  - (NO ATTEMPT) both unseen with no build attempt left: no round, the parts are listed, and the record
 *    says why; (NO TIME) the same when the deadline room says the round's gate would not fit;
 *  - (REPAIR) a proven finding buys a repair: its brief carries both parts, and no round is bought;
 *  - (AFTER) the review after a round lays the round's breaks again with the same judge at the round's
 *    head: the part held there is "unseen, closed by the test round", the other is "unseen" and still
 *    listed; each break's verdict before and after, and the round's start and end, are in the record
 *    and the comment; and, with two parts unseen again, no second round is bought;
 *  - (OWN BREAK) after the round, the review's own break of a part the round closed comes out unseen:
 *    the round's verdict decides that part's row, so it is not listed as unseen;
 *  - (CARRIED) a run whose earlier review bought a repair that carried unseen parts in its brief took
 *    its round there: two parts unseen later buy no round, and are listed;
 *  - (SHADOW) with the land switch off no round is bought.
 */
import { directRepairPrompt, directRepairVisit } from "../src/lean-direct-repair.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { MAX_BUILD_ATTEMPTS, next } from "../src/lean/machine.ts";
import { specFor } from "../src/lean/spec-for.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import type { Step } from "../src/lean/state.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { type Ctx, gated, issue } from "./lib/lean-direct-certificate-run-rig.ts";
import { A_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import { REGRESSION_CHECK, direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

const AC1 = "Each name's addresses are kept in the resolver's order";
const AC2 = "An empty answer from the resolver is reported as no address, not as an error";
const BODY = issue([
  { id: "AC1", text: AC1, verify: "test" },
  { id: "AC2", text: AC2, verify: "test" },
]);
const LIB =
  "pub fn resolve(v: &mut Vec<u32>) -> Vec<u32> {\n    if v.is_empty() { return vec![]; }\n    v.sort();\n    v.clone()\n}\n";
const probe = (w: string) => `#[cfg(test)]\nmod probe_${w} {\n    #[test]\n    fn t() {}\n}\n`;
const plant = (criterion: string, old: string, broken: string, w: string) =>
  JSON.stringify({
    criterion,
    file: "src/lib.rs",
    old,
    new: broken,
    probe_file: "src/lib.rs",
    probe: `plants/${w}.rs`,
  });
const FILES = {
  "plants/order.json": plant("AC1", "v.sort();", "v.reverse();", "order"),
  "plants/order.rs": probe("order"),
  "plants/empty.json": plant("AC2", "return vec![];", "return vec![0];", "empty"),
  "plants/empty.rs": probe("empty"),
};
const ORDER = "a list not already in the resolver's order";
const EMPTY = "an empty answer";
const PLANTS = [
  `PLANT: AC1 | ${ORDER} | plants/order.json`,
  `PLANT: AC2 | ${EMPTY} | plants/empty.json`,
];
const ROW = (c: string, t: string, p: string) =>
  `- ${c}, "${t}": the part "${p}" has no test in resolver.`;
/** The round's own parts in (AFTER): the first is held at the round's head, the second by no test. */
const CLOSED = "a name with two addresses";
const OPEN = "a resolver that answers nothing";

type Classes = Record<string, PartRow["class"]>;
const judge =
  (classes: Classes) =>
  async (plants: readonly PartPlant[]): Promise<PartRow[]> =>
    plants.map((p) => {
      // A break is the review's own or the round's, told apart by its probe; a side's verdict wins.
      const side = `${p.probe.includes("probe_r") ? "round" : "own"}:${p.row.part}`;
      const c = classes[side] ?? classes[p.row.part] ?? "unseen";
      return {
        ...p.row,
        class: c,
        why: c === "held" ? "held by tests::kept" : "no test went red",
        package: "resolver",
      };
    });

const roundPlant = (criterion: string, text: string, part: string) => ({
  ...{
    criterion,
    text,
    part,
    before: "unseen" as const,
    why: "no test went red",
    package: "resolver",
  },
  ...{
    file: "src/lib.rs",
    old: "v.sort();",
    new: "v.reverse();",
    probeFile: "src/lib.rs",
    probe: probe("r"),
  },
});

interface Ask {
  classes: Classes;
  findings?: string[];
  checks?: object;
  /** More breaks of the review's own, with their files. */
  more?: { files: object; plants: string[] };
  shadow?: true;
  ctx?: (ctx: Ctx) => void;
}

async function review(o: Ask) {
  const listed: string[] = [];
  const posted: string[] = [];
  let judged: string[] = [];
  let log: Step[] = [];
  const r = await direct(
    reviewer(
      { ...FILES, ...(o.checks ?? {}), ...(o.more?.files ?? {}) },
      [...(o.findings ?? []), ...PLANTS, ...(o.more?.plants ?? []), "REVIEW: DONE"].join("\n"),
    ),
    {
      fetchIssueBody: async () => BODY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      readyPr: async (_r: string, _n: number, note: string) => void listed.push(note),
      commentPr: async (_r: string, _n: number, body: string) => void posted.push(body),
      readComments: async () => [...posted],
      judgeParts: async (plants) => {
        judged = plants.map((p) => p.row.part);
        return judge(o.classes)(plants);
      },
    },
    (root) => {
      put(root, "src/lib.rs", LIB);
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "feat: a resolver");
      git(root, "push", "-q", "origin", "main");
    },
    (ctx) => {
      gated({ legSeconds: { unit: 600 } })(ctx);
      o.ctx?.(ctx);
      const published = ctx.steps.findLast((s) => s.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
      log = ctx.steps;
    },
    o.shadow ? {} : { PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" },
  );
  return { r, listed, posted, judged, log };
}

const BOTH: Classes = { [ORDER]: "unseen", [EMPTY]: "unseen" };
const env = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
const landOn = <T>(f: () => T): T => {
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  try {
    return f();
  } finally {
    if (env === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = env;
  }
};

// (TWO)
{
  const { r, listed, posted, log } = await review({ classes: BOTH });
  const round = r.outcome?.directTestRound ?? [];
  assert(
    round.map((p) => `${p.criterion}:${p.before}:${p.old}`).join() ===
      "AC1:unseen:v.sort();,AC2:unseen:return vec![];",
    `(TWO) two unseen parts buy the round, with each break and its verdict before it (${JSON.stringify(round)}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(
    posted.length === 0 && listed.length === 0 && r.outcome?.prReadBack === undefined,
    `(TWO) nothing is posted and the PR is not marked ready (${posted.length} posted, ${listed.length} ready)`,
  );
  const saved = buildOutcome({ ...r.outcome }, "review");
  const run = { state: "review", steps: log, counters: { buildAttempts: 1, reviewDone: false } };
  const to = landOn(() => next({ ...(run as never) }, saved));
  assert(
    outcomeProblem({ ...r.outcome }, "review") === undefined &&
      saved.directTestRound?.length === 2 &&
      to.state === "direct" &&
      to.counters.buildAttempts === 2,
    `(TWO) the record keeps the round, and it is a build round to direct (${to.state}, ${to.counters.buildAttempts})`,
  );
  const visit = directRepairVisit(
    [...log, { key: "7:review:0", state: "review", startedAt: 3, outcome: saved }],
    "7:direct:1",
  );
  const read = specFor(BODY, { baseSha: "", branch: "" } as never);
  const brief =
    visit === undefined || !read.ok
      ? ""
      : directRepairPrompt({
          issue: 7,
          worktree: "/wt",
          head: visit.head,
          spec: read.spec,
          rows: visit.rows,
          ...(visit.parts ? { parts: visit.parts } : {}),
          testRound: visit.testRound === true,
        });
  assert(
    visit?.testRound === true &&
      brief.includes(ORDER) &&
      brief.includes(EMPTY) &&
      brief.includes("add tests only") &&
      !brief.includes("## Proven findings"),
    `(TWO) the round's child gets the parts in one brief, tests only, no findings (${brief.slice(-700)})`,
  );
}

// (ONE)
{
  const { r, posted, listed } = await review({ classes: { [ORDER]: "held", [EMPTY]: "unseen" } });
  assert(
    r.outcome?.directTestRound === undefined &&
      r.outcome?.directNoTestRound === undefined &&
      listed.length === 1 &&
      posted.length === 1 &&
      (posted[0] ?? "").split("\n").includes(ROW("AC2", AC2, EMPTY)),
    `(ONE) one unseen part buys no round and is listed (${JSON.stringify(posted)}; ${r.outcome?.reason})`,
  );
}

// (NO ATTEMPT) (NO TIME)
for (const out of ["attempt", "time"] as const) {
  const { r, posted } = await review({
    classes: BOTH,
    ctx: (ctx) => {
      if (out === "attempt") ctx.run.counters.buildAttempts = MAX_BUILD_ATTEMPTS;
      else {
        ctx.run.deadlineMs = 1 + 3 * 3_600_000;
        const v = ctx.steps.find((s) => s.state === "direct")?.outcome?.directVerify;
        if (v !== undefined) v.legSeconds = { unit: 4 * 3_600 };
      }
    },
  });
  const why = r.outcome?.directNoTestRound ?? "";
  const said =
    out === "attempt"
      ? why ===
        `no test round: no build attempt is left (${MAX_BUILD_ATTEMPTS} of ${MAX_BUILD_ATTEMPTS})`
      : /^no test round: the cycle deadline leaves \d+ min; after a test round child/.test(why);
  assert(
    said &&
      (r.outcome?.reason ?? "").endsWith(why) &&
      r.outcome?.directTestRound === undefined &&
      posted.length === 1 &&
      (posted[0] ?? "").split("\n").includes(ROW("AC1", AC1, ORDER)) &&
      outcomeProblem({ ...r.outcome }, "review") === undefined &&
      buildOutcome({ ...r.outcome }, "review").directNoTestRound === why,
    `(NO ${out.toUpperCase()}) no round, the parts listed, the record says why (${why}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (REPAIR)
{
  const { r, posted, log } = await review({
    classes: BOTH,
    findings: [A_FINDING],
    checks: { "proof-checks/a.sh": REGRESSION_CHECK },
  });
  const saved = buildOutcome({ ...r.outcome }, "review");
  const visit = directRepairVisit(
    [...log, { key: "7:review:0", state: "review", startedAt: 3, outcome: saved }],
    "7:direct:1",
  );
  const parts = (visit?.parts ?? []).map((p) => p.part).join();
  assert(
    r.outcome?.proofBlocking?.length === 1 &&
      r.outcome?.directTestRound === undefined &&
      visit?.testRound === undefined &&
      parts === `${ORDER},${EMPTY}` &&
      posted.length === 0,
    `(REPAIR) the bought repair carries both parts in its brief, and no round is bought (${parts}; ${r.outcome?.reason})`,
  );
}

/** The review after a round that ran at the ready head: the round's breaks are laid again. */
const afterRound = (classes: Classes, more?: Ask["more"]) =>
  review({
    classes,
    ...(more === undefined ? {} : { more }),
    ctx: (ctx) => {
      const first = ctx.steps.find((s) => s.state === "direct")?.outcome;
      const head = first?.directHead ?? "";
      ctx.steps.push(
        {
          key: "7:review:0",
          state: "review",
          startedAt: 3,
          outcome: {
            kind: "done",
            directTestRound: [roundPlant("AC1", AC1, CLOSED), roundPlant("AC2", AC2, OPEN)],
          },
        },
        {
          key: "7:direct:1",
          state: "direct",
          startedAt: 4,
          outcome: {
            kind: "delivered",
            directHead: head,
            ...(first?.directVerify ? { directVerify: first.directVerify } : {}),
            ...(first?.ticketReview ? { ticketReview: first.ticketReview } : {}),
            directTestRoundRan: {
              startedAt: Date.UTC(2027, 0, 1, 10),
              endedAt: Date.UTC(2027, 0, 1, 10, 20),
              from: "f".repeat(40),
              head,
            },
          },
        },
        {
          key: "7:publish:1",
          state: "publish",
          startedAt: 5,
          outcome: { kind: "ok", publishedHead: head },
        },
      );
      ctx.stepKey = "7:review:1";
      ctx.now = () => Date.UTC(2027, 0, 1, 10, 40);
    },
  });

// (AFTER)
{
  const { r, posted, judged } = await afterRound({ ...BOTH, [CLOSED]: "held", [OPEN]: "unseen" });
  const after = r.outcome?.directTestRoundParts;
  const text = posted[0] ?? "";
  assert(
    judged.join() === `${ORDER},${EMPTY},${CLOSED},${OPEN}`,
    `(AFTER) the same judge lays the round's breaks again, in the review's one call (${judged.join()})`,
  );
  assert(
    after?.parts.map((p) => `${p.part}:${p.before}>${p.after}`).join() ===
      `${CLOSED}:unseen>held,${OPEN}:unseen>unseen` &&
      after?.startedAt === Date.UTC(2027, 0, 1, 10) &&
      after?.endedAt === Date.UTC(2027, 0, 1, 10, 40) &&
      buildOutcome({ ...r.outcome }, "review").directTestRoundParts?.parts.length === 2,
    `(AFTER) each part's verdict before and after, and the round's times, are in the record (${JSON.stringify(after)}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
  const lines = text.split("\n");
  assert(
    posted.length === 1 &&
      lines.includes(`- AC1, "${AC1}": the part "${CLOSED}": unseen, closed by the test round.`) &&
      lines.includes(`- AC2, "${AC2}": the part "${OPEN}": unseen.`) &&
      text.includes("From 2027-01-01T10:00:00Z to 2027-01-01T10:40:00Z") &&
      text.includes("Closed by the test round: 1 of 2 parts."),
    `(AFTER) the comment says the round ran, when, and which part it closed (${text})`,
  );
  assert(
    lines.includes(ROW("AC2", AC2, OPEN)) && !lines.includes(ROW("AC1", AC1, CLOSED)),
    "(AFTER) the part still unseen after the round is listed; the closed one is not",
  );
  assert(
    r.outcome?.directTestRound === undefined &&
      r.outcome?.directNoTestRound === "no test round: a run takes one, and this run took it",
    `(AFTER) two parts unseen again buy no second round (${r.outcome?.directNoTestRound})`,
  );
}

// (OWN BREAK)
{
  const { r, posted } = await afterRound(
    { ...BOTH, [`round:${CLOSED}`]: "held", [`own:${CLOSED}`]: "unseen", [OPEN]: "unseen" },
    {
      files: {
        "plants/closed.json": plant("AC1", "v.clone()", "v.split_off(0)", "closed"),
        "plants/closed.rs": probe("closed"),
      },
      plants: [`PLANT: AC1 | ${CLOSED} | plants/closed.json`],
    },
  );
  const lines = (posted[0] ?? "").split("\n");
  const own = r.outcome?.directParts?.find((p) => p.part === CLOSED);
  assert(
    own?.class === "unseen" &&
      r.outcome?.directTestRoundParts?.parts.find((p) => p.part === CLOSED)?.after === "held" &&
      lines.includes(`- AC1, "${AC1}": the part "${CLOSED}": unseen, closed by the test round.`) &&
      !lines.includes(ROW("AC1", AC1, CLOSED)) &&
      lines.includes(ROW("AC2", AC2, OPEN)),
    `(OWN BREAK) a part the round closed is not listed again for the review's own unseen break of it (${JSON.stringify(own)}; ${posted[0]})`,
  );
}

// (CARRIED)
{
  const { r, posted } = await review({
    classes: BOTH,
    ctx: (ctx) => {
      const first = ctx.steps.find((s) => s.state === "direct")?.outcome;
      const head = first?.directHead ?? "";
      const carried: PartRow = {
        ...{ criterion: "AC1", text: AC1, part: ORDER, class: "unseen" },
        why: "no test went red",
      };
      ctx.steps.push(
        {
          key: "7:review:0",
          state: "review",
          startedAt: 3,
          outcome: { kind: "done", proofBlocking: [], directParts: [carried] },
        },
        { key: "7:direct:1", state: "direct", startedAt: 4, outcome: { ...first } as never },
        {
          key: "7:publish:1",
          state: "publish",
          startedAt: 5,
          outcome: { kind: "ok", publishedHead: head },
        },
      );
      ctx.stepKey = "7:review:1";
    },
  });
  const why = r.outcome?.directNoTestRound;
  assert(
    r.outcome?.directTestRound === undefined &&
      why === "no test round: a run takes one, and this run's repair carried the parts" &&
      (posted[0] ?? "").split("\n").includes(ROW("AC1", AC1, ORDER)),
    `(CARRIED) a run whose repair carried the parts buys no later round, and lists them (${why}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

// (SHADOW)
{
  const { r } = await review({ classes: BOTH, shadow: true });
  assert(
    r.outcome?.directTestRound === undefined && r.outcome?.directNoTestRound === undefined,
    "(SHADOW) with the land switch off no round is bought",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-test-round");

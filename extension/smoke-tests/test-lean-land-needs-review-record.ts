#!/usr/bin/env bun
/**
 * lean/land — a run merges only a head its own review completed on (#2795): no switch and no direct route
 * gets past the rule. The rows that need a review state no scripted child can reach (missing, undecided,
 * another head's) are the loaded record with that one fact changed, handed to the production `landOutcome`.
 */
import { landDeps } from "../src/lean/land-deps.ts";
import { landOutcome } from "../src/lean/land.ts";
import { judgedBy } from "../src/lean-land-review.ts";
import { buildReviewRecord, reviewRecordProblem } from "../src/lean/state-outcome-gates.ts";
import type { Outcome, Step } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { assertHeld, clean, stopped } from "./lib/lean-land-needs-review-rig.ts";

const { assert, failures } = makeAssert();

// ── no switch makes an incomplete review land ──────────────────────────────
for (const [key, value] of [
  ["PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE", "1"],
  ["PI_ENSEMBLE_REVIEW_ENFORCE", "0"],
  ["PI_ENSEMBLE_LEAN_REVIEW_INCOMPLETE_HEAD", "0"],
  ["PI_ENSEMBLE_LEAN_DIRECT_REVIEW", "0"],
  ["PI_ENSEMBLE_LEAN_DIRECT_REVIEW_REPORT_ONLY", "0"],
  ["PI_ENSEMBLE_MERGE_AUTHORITY", "0"],
] as [string, string][]) {
  const before = process.env[key];
  process.env[key] = value;
  try {
    const rig = await landRig({ forge: "github", review: stopped });
    assertHeld(assert, `${key}=${value}`, rig, await rig.drive(), /review stopped/);
  } finally {
    if (before === undefined) delete process.env[key];
    else process.env[key] = before;
  }
}

// ── the direct route, through the engine, still cannot land ────────────────
for (const value of ["1", "0"]) {
  const key = "PI_ENSEMBLE_LEAN_DIRECT_REVIEW";
  const before = process.env[key];
  process.env[key] = value;
  try {
    const rig = await landRig({ forge: "github", review: clean });
    rig.handlers.direct = async () => ({
      kind: "delivered",
      directHead: git(rig.wt, "rev-parse", "HEAD"),
    });
    rig.handlers.ci = async () => ({ kind: "green", reason: "scripted" });
    const r = await rig.drive({ directFirst: true });
    const f = rig.forge.read();
    assert(
      !f.merged && f.draft && r.state === "handed-back" && r.run.steps.some((s) => s.state === "direct"),
      `direct route, ${key}=${value}: a draft, never merged (${walk(r.run)} ${r.run.result?.reason})`,
    );
  } finally {
    if (before === undefined) delete process.env[key];
    else process.env[key] = before;
  }
}

// ── the field the rule reads: refused at load when malformed, kept when not ─
{
  const rec = (judged: unknown) => ({ rounds: [], waves: [], judged });
  const good = { head: "a".repeat(40), blocking: 1 };
  for (const bad of [
    null,
    "x",
    {},
    { ...good, head: "abc" },
    { ...good, blocking: -1 },
    { ...good, blocking: 0.5 },
    { head: good.head },
  ])
    assert(
      /review\.judged/.test(reviewRecordProblem(rec(bad)) ?? ""),
      `judged ${JSON.stringify(bad)} is refused at load`,
    );
  assert(
    reviewRecordProblem(rec(good)) === undefined &&
      reviewRecordProblem(rec(undefined)) === undefined &&
      JSON.stringify(buildReviewRecord(rec(good)).judged) === JSON.stringify(good) &&
      !("judged" in buildReviewRecord(rec(undefined))),
    "a well-formed judged is kept, and an older record without one still loads",
  );
  const round = { head: good.head, reported: [] };
  assert(
    judgedBy(good.head, round, "HIGH")?.blocking === 0 &&
      judgedBy("b".repeat(40), round, "HIGH") === undefined,
    "two gates that read different commits judged no head",
  );
}

// ── the record rows: one fact of a landing's own log changed at a time ─────
{
  const rig = await landRig({ forge: "github", review: clean });
  rig.handlers.land = async () => ({ kind: "refused", reason: "kept open for the rows below" });
  const base = (await rig.drive()).run;
  const at = base.steps.findIndex((s) => s.state === "land");
  const log = base.steps.slice(0, at);
  const head = log.find((s) => s.state === "verify")?.outcome?.verifiedHead as string;
  const reviewed = log.find((s) => s.state === "review")?.outcome as Outcome;
  const withReview = (outcome: Outcome | undefined): Step[] =>
    log.map((s) =>
      s.state !== "review"
        ? s
        : { key: s.key, state: s.state, startedAt: s.startedAt, ...(outcome ? { outcome } : {}) },
    );
  const judged = { head, blocking: 0 };
  const rounds = reviewed.review?.rounds ?? [];
  const oc = (over: Partial<Outcome>, review: object = {}): Outcome => ({
    ...reviewed,
    ...over,
    review: { rounds, waves: [], judged, ...review },
  });
  const direct: Step = {
    key: "7:direct:0",
    state: "direct",
    startedAt: 1,
    outcome: { kind: "delivered", directHead: head },
  };
  const table: [string, Step[], RegExp | undefined][] = [
    ["control", withReview(oc({})), undefined],
    ["fell-through direct step", [{ ...direct, outcome: { kind: "fell-through" } }, ...withReview(oc({}))], undefined],
    ["missing", log.filter((s) => s.state !== "review"), /no review step/],
    ["undecided", withReview(undefined), /recorded no verdict/],
    ["an older complete review behind an undecided one", [...withReview(oc({})), { key: "7:review:1", state: "review", startedAt: 9 }], /recorded no verdict/],
    ["errored", withReview(oc({ kind: "error", message: "lens died" })), /ended in an error: lens died/],
    ["stopped", withReview(oc({ reviewBound: { wave: "fix", unreviewedLanes: [], reason: "clock" } })), /review stopped.*clock/],
    ["no judged head", withReview(oc({}, { judged: undefined })), /did not record/],
    ["no judged round", withReview(oc({}, { rounds: [] })), /did not record/],
    ["another head", withReview(oc({}, { judged: { head: "b".repeat(40), blocking: 0 } })), /judged b{12}, not/],
    ["blocking left", withReview(oc({}, { judged: { head, blocking: 2 } })), /left 2 blocking findings/],
    ["direct route, everything else complete", [direct, ...withReview(oc({}))], /direct step/],
  ];
  const land = async (steps: Step[], during?: (steps: Step[]) => void) => {
    const calls: string[] = [];
    const out = await landOutcome(
      { repoRoot: rig.repoRoot, issue: 7, run: { ...base, steps }, steps, stepKey: "7:land:0", now: () => 1 },
      {
        ...landDeps(),
        changedPaths: async () => ({ ok: true, paths: ["src/a.ts"], mainline: "main" }),
        loadConfig: async () => ({ autoMerge: true }),
        openPr: async () => 42,
        evidence: async () => {
          calls.push("evidence");
          return { ok: true, failing: [], inconclusive: [], headOid: head, baseBranch: "main", crossRepository: false };
        },
        checkAuthor: async () => {
          during?.(steps);
          return { ok: true };
        },
        toDraft: async () => void calls.push("draft"),
        merge: async () => void calls.push("merge"),
        stateAfter: async () => "MERGED",
      },
    );
    return { out, calls };
  };
  for (const [name, steps, why] of table) {
    const { out, calls } = await land(steps);
    if (why === undefined)
      assert(out.kind === "merged" && calls.includes("merge"), `record, ${name}: merges (${out.reason})`);
    else
      assert(
        out.kind === "refused" && why.test(out.reason ?? "") && calls.join() === "draft",
        `record, ${name}: refused before the forge's evidence is read, as a draft (${out.reason} [${calls.join()}])`,
      );
  }
  // Asked again immediately before the merge, of the record as it stands then.
  const { out, calls } = await land(withReview(oc({})), (steps) => {
    const i = steps.findIndex((s) => s.state === "review");
    steps[i] = { ...(steps[i] as Step), outcome: { kind: "error", message: "late" } };
  });
  assert(
    out.kind === "refused" && calls.join() === "evidence,draft",
    `asked again right before the merge (${out.reason} [${calls.join()}])`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());

#!/usr/bin/env bun
/**
 * lean/land — a run merges only a head its own review completed on (#2795).
 *
 * Every row is a real run over the production handlers and a fake forge (`lib/lean-land-review-rig.ts`),
 * with `autoMerge: true`, a green verify and a green CI: the review is the one thing that differs, and
 * "did it merge" is read off the forge. The rows that need a review state no scripted child can reach
 * (missing, undecided, another head's) are the loaded record with that one fact changed, handed to the
 * production `landOutcome`.
 */
import { landDeps } from "../src/lean/land-deps.ts";
import { landOutcome } from "../src/lean/land.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { judgedBy } from "../src/lean-land-review.ts";
import { buildReviewRecord, reviewRecordProblem } from "../src/lean/state-outcome-gates.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import { type Outcome, type Step, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type LandRig, cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import { waveDeps } from "./lib/lean-review-bound-fixtures.ts";
import {
  BRANCH,
  blockingFinding,
  carriedLensRound,
  cleanupRoots,
  depsWith,
  fixerThatCommits,
  git,
  lensRoundFor,
  lensRoundWith,
  result,
} from "./lib/lean-review-fixtures.ts";
import { put } from "./lib/lean-build-fixture.ts";

const { assert, failures } = makeAssert();
type Forge = "github" | "gitlab";
type Review = (ctx: HandlerCtx, rig: LandRig) => Promise<Outcome>;

/** The wave's clock passes the step's minutes once the fixer has pushed: the re-review is never bought. */
const stopped: Review = (ctx) => {
  let moved = 0;
  const t0 = ctx.now();
  const fix = fixerThatCommits("stopped");
  const deps = waveDeps(async (spec) => {
    const done = await fix(spec);
    moved = 40 * 60_000;
    return done;
  }, 30);
  return reviewOutcome({ ...ctx, now: () => t0 + moved }, deps);
};
const clean: Review = (ctx) => reviewOutcome(ctx, depsWith({}));
/** One wave, re-reviewed clean (`left: []`) or with rows the fix itself introduced. */
const fixed =
  (left: Parameters<typeof lensRoundFor>[2]): Review =>
  (ctx) =>
    reviewOutcome(
      ctx,
      depsWith({
        lens: async (a) =>
          a.wave === "fix"
            ? lensRoundFor(a, left.length === 0 ? "APPROVED" : "ISSUES_FOUND", left)
            : lensRoundWith("ISSUES_FOUND", [blockingFinding()]),
        dispatch: fixerThatCommits("fixed"),
      }),
    );

const merges = (rig: LandRig): boolean => rig.forge.read().merged;

/** A held landing: nothing merged, exit 10, the PR a draft on the forge, the cause named everywhere. */
function assertHeld(label: string, rig: LandRig, r: Awaited<ReturnType<LandRig["drive"]>>, why: RegExp) {
  const f = rig.forge.read();
  assert(!f.merged, `${label}: nothing merged (${walk(r.run)})`);
  assert(r.state === "handed-back" && r.code === 10, `${label}: handed back at exit 10 (${r.state})`);
  assert(f.draft, `${label}: the forge holds the PR as a draft`);
  let kept: string;
  try {
    kept = String(rig.stored().steps.find((s) => s.state === "land")?.outcome?.draft);
  } catch (err) {
    kept = String(err);
  }
  assert(kept === "true", `${label}: the held record loads again, with its draft state (${kept})`);
  const said = f.comments.at(-1) ?? "";
  assert(why.test(said), `${label}: the comment names the cause (${said.slice(0, 260)})`);
  const doc = leanIssueResult(r.run, r.code);
  assert(
    doc.prState === "draft" && doc.cap === undefined && why.test(doc.failure?.message ?? ""),
    `${label}: the host document says draft, offers no merge cap and names the cause (${doc.prState} ${String(doc.cap)} ${doc.failure?.message})`,
  );
}

// ── the rows a real review reaches, on both forges ─────────────────────────
const rows: [string, Review, RegExp | undefined][] = [
  ["complete", clean, undefined],
  ["complete after a fix wave", fixed([]), undefined],
  ["complete with a below-bar row left", fixed([blockingFinding({ severity: "LOW" })]), undefined],
  ["stopped after the fix", stopped, /review stopped.*minutes budget 30 exceeded/s],
  [
    "blocking finding left",
    fixed([blockingFinding({ title: "the fix introduced this" })]),
    /left 1 blocking finding/,
  ],
];
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [name, review, why] of rows) {
    const label = `${forge}, ${name}`;
    const rig = await landRig({ forge, review });
    const r = await rig.drive();
    if (why !== undefined) {
      assertHeld(label, rig, r, why);
      continue;
    }
    const f = rig.forge.read();
    assert(
      f.merged && r.state === "landed" && r.code === 0,
      `${label}: still lands (${r.state} ${r.run.result?.reason} ${walk(r.run)})`,
    );
    assert(
      f.mergedAt === git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`) && !f.draft,
      `${label}: pinned to the reviewed head (${f.mergedAt})`,
    );
  }

// ── a review that throws never reached `land`, and still does not ──────────
const throwing: [string, Review][] = [
  ["errored", (ctx) => reviewOutcome(ctx, depsWith({ lens: () => Promise.reject(new Error("no")) }))],
  [
    "incomplete lens round",
    (ctx) => reviewOutcome(ctx, depsWith({ lens: async () => lensRoundWith("REVIEW_INCOMPLETE", []) })),
  ],
  [
    "unreadable verdict",
    (ctx) =>
      reviewOutcome(ctx, depsWith({ adversarial: async () => result({ loopOutcome: "infra-failure" }) })),
  ],
  [
    "carried blocking row",
    (ctx) =>
      reviewOutcome(
        ctx,
        depsWith({
          lens: async (a) =>
            a.wave === "fix"
              ? carriedLensRound(a, [blockingFinding()])
              : lensRoundWith("ISSUES_FOUND", [blockingFinding()]),
          dispatch: fixerThatCommits("carried"),
        }),
      ),
  ],
];
for (const [name, review] of throwing) {
  const rig = await landRig({ forge: "github", review });
  const r = await rig.drive();
  assert(
    !merges(rig) && r.state === "handed-back" && !r.run.steps.some((s) => s.state === "land"),
    `${name}: handed back before land (${walk(r.run)})`,
  );
}

// ── a head that moved between the review and the landing ───────────────────
{
  // A red CI buys a fix round: its head is verified and green, and no review read it.
  const rig = await landRig({ forge: "github", review: clean });
  let asked = 0;
  rig.handlers.ci = async () => ({ kind: asked++ === 0 ? "red" : "green", reason: "scripted" });
  let built = 0;
  rig.handlers.build = async () => {
    if (++built === 2) {
      put(rig.wt, "ci-fix.ts", "export const x = 1;\n");
      git(rig.wt, "add", "-A");
      git(rig.wt, "commit", "-q", "-m", "fix: ci");
    }
    return { kind: "ok" };
  };
  assertHeld("moved by a CI fix round", rig, await rig.drive(), /review judged [0-9a-f]{12}, not/);
}
{
  // Somebody else's push after CI: the PR's head is not the judged one.
  const rig = await landRig({ forge: "github", review: clean });
  rig.handlers.ci = async () => {
    put(rig.wt, "stranger.ts", "export const x = 1;\n");
    git(rig.wt, "add", "-A");
    git(rig.wt, "commit", "-q", "-m", "feat: a stranger");
    git(rig.wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
    return { kind: "green", reason: "scripted" };
  };
  const r = await rig.drive();
  assert(!merges(rig) && r.state === "handed-back", `moved by a push: nothing merged (${walk(r.run)})`);
}

// ── resumed at `land`: the rule is asked of the loaded record ──────────────
for (const [name, review, lands] of [
  ["complete", clean, true],
  ["stopped", stopped, false],
] as [string, Review, boolean][]) {
  const rig = await landRig({ forge: "github", review });
  // The process dies inside `land`: the write-ahead is the last thing on disk.
  rig.handlers.land = () => {
    throw Object.assign(new Error("killed"), { killed: true });
  };
  await rig.drive();
  const run = rig.stored();
  const { result: _stamp, ...rest } = run;
  saveRun(rig.repoRoot, {
    ...rest,
    state: "land",
    steps: run.steps.map((s) =>
      s.state === "land" ? { key: s.key, state: s.state, startedAt: s.startedAt } : s,
    ),
  });
  delete rig.handlers.land;
  const r = await rig.drive();
  const counted = r.run.steps.filter((s) => s.state === "review").length;
  assert(counted === 1, `resume, ${name}: the review is not run again (${walk(r.run)})`);
  if (lands) assert(merges(rig) && r.state === "landed", `resume, ${name}: lands (${r.run.result?.reason})`);
  else assertHeld(`resume, ${name}`, rig, r, /review stopped/);
}

// ── no grant: nothing was going to merge, and the PR is left as it was ─────
{
  const rig = await landRig({ forge: "github", review: stopped, autoMerge: false });
  const r = await rig.drive();
  const doc = leanIssueResult(r.run, r.code);
  assert(
    !merges(rig) && !rig.forge.read().draft && doc.cap === "review-incomplete",
    `no grant, stopped: the ready PR keeps the review-incomplete cap (${String(doc.cap)} ${doc.prState})`,
  );
}

// ── a draft write the forge refuses never turns into a merge ───────────────
{
  const rig = await landRig({ forge: "github", review: stopped });
  rig.forge.patch({ draftFails: true });
  const r = await rig.drive();
  const doc = leanIssueResult(r.run, r.code);
  assert(
    !merges(rig) && doc.prState === "ready" && doc.cap === "review-incomplete",
    `draft refused: nothing merged, the host is told review-incomplete (${doc.prState} ${String(doc.cap)})`,
  );
  assert(
    /could not be put back to draft/.test(doc.failure?.message ?? ""),
    `draft refused: the record says so (${doc.failure?.message})`,
  );
}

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
    assertHeld(`${key}=${value}`, rig, await rig.drive(), /review stopped/);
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

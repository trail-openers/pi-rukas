#!/usr/bin/env bun
import { landableHead } from "../src/lean-direct-land.ts";
import { engineFacts } from "../src/lean/engine-facts.ts";
/**
 * test-lean-direct-land — a CERTIFIED direct head lands, behind `PI_ENSEMBLE_LEAN_DIRECT_LAND=1`
 * (off by default).
 *
 * A real direct step, a real proof review and the real certificate, from
 * `lib/lean-direct-certificate-run-rig.ts`; only the children are stubbed. The forge is a recorder: the
 * ready call `review` makes and the merge call `land` makes are both asserted on what reached it.
 *
 * Quality (the certificate) withholds a head at `review`; permission and safety (the merge grant, the
 * merge author, gate files) are judged by `land`, which also checks the forge's own evidence.
 *
 *  (L1) switch on, clean certificate -> the PR is marked ready once, `review` routes to `ci`, and `land`
 *       merges the certified head, pinned to it and read back;
 *  (L2) switch on, one quality condition false per row -> the PR is NOT marked ready, `review` hands back,
 *       and `land` refuses, naming the certificate's cause;
 *  (L2b) switch on, an unproven HIGH -> nothing withholds it: ready, routed to `ci`, merged like L1;
 *  (L3) switch on, `land`'s own refusals (CI red, the grant off) -> no merge, naming the refusal;
 *  (L4) switch on, `--merge` given and `autoMerge` absent in the record -> the certified head lands;
 *  (L5) switch off, all four true -> no ready call, `review` hands back, nothing merges (as before).
 */
import type { HandlerCtx } from "../src/lean/engine.ts";
import type { LandDeps, MergeCall } from "../src/lean/land-deps.ts";
import { landOutcome } from "../src/lean/land.ts";
import { next } from "../src/lean/machine.ts";
import type { LeanRun, Outcome, Step } from "../src/lean/state.ts";
import type { MergeEvidence } from "../src/work-driver-merge-evidence.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { A, G, gated, run } from "./lib/lean-direct-certificate-run-rig.ts";
import { A_FINDING, G_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_LAND";

type Case = NonNullable<Parameters<typeof run>[0]>;
type RigCtx = Parameters<NonNullable<Case["onCtx"]>>[0];

interface Opts {
  failing?: string[];
  /** `"absent"`: the record says nothing about auto-merge. */
  autoMerge?: boolean | "absent";
  /** `--merge`, stated on the run record. */
  callerMerge?: boolean;
}

interface Land {
  outcome?: Outcome;
  calls: MergeCall[];
  ready: number[];
  /** What was posted on the PR about findings that do not hold it. */
  listed: string[];
  routed?: string;
  head: string;
  steps: Step[];
  run: LeanRun;
}

/** Review the way the engine does (recording the ready call), then land what the forge reports. */
async function drive(c: Case, opts: Opts = {}): Promise<Land> {
  const ready: number[] = [];
  const listed: string[] = [];
  let captured: RigCtx | undefined;
  const r = await run({
    ...c,
    over: {
      ...c.over,
      readyPr: async (_repo: string, pr: number, note: string) => {
        listed.push(note);
        ready.push(pr);
      },
    },
    onCtx: (ctx) => {
      captured = ctx;
      (c.onCtx ?? gated())(ctx);
      // The PR that `publish` recorded before the review: the one marked ready and landed.
      const published = ctx.steps.findLast((step) => step.state === "publish")?.outcome;
      if (published === undefined) throw new Error("the rig's log holds no publish");
      published.prUrl = "https://github.com/o/r/pull/42";
    },
  });
  if (captured === undefined) throw new Error("the rig handed no context");
  const ctx = captured;
  const direct = ctx.steps.find((s) => s.state === "direct")?.outcome?.directHead;
  const head = typeof direct === "string" ? direct : "";
  const review: Step = { key: "7:review:0", state: "review", startedAt: 3, outcome: r.outcome };
  const steps = [...ctx.steps, review];
  const routed = next(
    { ...ctx.run, state: "review", steps, counters: { ...ctx.run.counters } },
    r.outcome as Outcome,
  ).state;

  const calls: MergeCall[] = [];
  const ev: MergeEvidence = {
    ok: true,
    failing: opts.failing ?? [],
    inconclusive: [],
    baseBranch: "main",
    crossRepository: false,
    headOid: head,
    mergeStateStatus: "CLEAN",
  } as MergeEvidence;
  const deps = {
    evidence: async () => ev,
    openPr: async () => 42,
    paused: async () => ({ paused: false, why: "no open merge-paused issue" }),
    merge: async (_repo: string, call: MergeCall) => {
      calls.push(call);
    },
    stateAfter: async () => "MERGED",
    checkAuthor: async () => ({ ok: true }),
    toDraft: async () => {},
    judge: () => () => Promise.reject(new Error("no policy judge in this row")),
    changedPaths: async () => ({ ok: true, paths: ["feature.ts"], mainline: "main" }),
    loadConfig: async () =>
      opts.autoMerge === "absent" ? {} : { autoMerge: opts.autoMerge !== false },
  } as unknown as LandDeps;
  const run2 =
    opts.callerMerge === true ? { ...ctx.run, callerMerge: "allowed" as const } : ctx.run;
  const outcome = await landOutcome(
    { ...ctx, run: run2, steps } as unknown as HandlerCtx,
    deps,
  ).catch((err: unknown) => ({ kind: "threw", reason: String(err) }) as Outcome);
  return { outcome, calls, ready, listed, routed, head, steps, run: ctx.run };
}

const mergedCertified = (r: Land) =>
  r.outcome?.kind === "merged" &&
  r.calls.length === 1 &&
  r.calls[0]?.headOid === r.head &&
  r.calls[0]?.method === "squash";

process.env[SWITCH] = "1";

// (L1) a clean certificate, switch on: ready once, to ci, merged on the certified head.
{
  const r = await drive({});
  assert(r.ready.length === 1, `(L1) the PR is marked ready once, before ci (${r.ready.length})`);
  assert(r.routed === "ci", `(L1) a clean direct review routes to ci (${String(r.routed)})`);
  assert(
    mergedCertified(r),
    `(L1) the certified head is merged, pinned and squashed (${JSON.stringify(r.outcome)}, calls=${r.calls.length})`,
  );
  // A direct head that is not a full commit oid (a short prefix, a ref) is no landable head.
  const short = r.steps.map((s) =>
    s.state === "direct" && s.outcome
      ? { ...s, outcome: { ...s.outcome, directHead: r.head.slice(0, 12) } }
      : s,
  );
  assert(
    landableHead(r.steps) === r.head && landableHead(short) === undefined,
    "(L1) only a full 40-hex direct head is landable",
  );
}

// (L2) one quality condition false per row: not ready, handed back, and land names the cause.
/** The head gains one commit that touches `file`, before review reads the range (as the certificate rows do). */
const touching =
  (file: string): Case["onCtx"] =>
  (ctx) => {
    const wt = `${ctx.repoRoot}/.worktrees/lean-7`;
    put(wt, file, "x\n");
    git(wt, "add", "-f", file);
    git(wt, "commit", "-qm", "feat: touch a gate file");
    git(wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
    const head = git(wt, "rev-parse", "HEAD");
    for (const s of ctx.steps) {
      if (s.state === "direct" && s.outcome) s.outcome.directHead = head;
      if (s.state === "publish" && s.outcome) s.outcome.publishedHead = head;
    }
    gated()(ctx);
  };
const quality: [string, Case, string, string?][] = [
  // Permission-adjacent paths the certificate also guards: land's own hold misses them, so the
  // certificate is the only guard on them (`isGateFile` in lean-direct-certificate-read.ts).
  ["(5) a nested .gitmodules", { onCtx: touching("sub/.gitmodules") }, "touches-gate-file"],
  [
    "(5) a doctrine prose file below root",
    { onCtx: touching("pkg/CLAUDE.md") },
    "touches-gate-file",
  ],
  // A pre-existing test edited so its base version fails: the certificate's roster rule withholds it, and
  // nothing on the direct route accepts it.
  [
    "(6) a weakened edited test whose base version is red",
    {
      onCtx: gated({
        roster: { total: 3, failed: 0, baseVersionRed: 1, editedFiles: ["t_test.sh"] },
      }),
    },
    "roster-land-rule",
  ],
  ["(1) direct gate red", { onCtx: gated({ verdict: "red", reason: "red" }) }, "gate-red", "direct"],
  [
    "(2) proven regression",
    { checks: A, findings: A_FINDING, fix: false },
    "finding-remaining",
    "direct",
  ],
];
for (const [name, c, cause, route = "handback"] of quality) {
  const r = await drive(c);
  const reason = r.outcome?.reason ?? "";
  assert(r.ready.length === 0, `(L2) ${name}: the PR is NOT marked ready`);
  assert(r.routed === route, `(L2) ${name}: review routes to ${route} (${String(r.routed)})`);
  assert(r.calls.length === 0, `(L2) ${name}: no merge was attempted`);
  assert(
    r.outcome?.kind === "refused" && reason.includes(cause),
    `(L2) ${name}: land refuses, naming ${cause} (${reason})`,
  );
}

// (L2b) an unproven HIGH does not withhold: the head is ready, routed to ci, and merged like L1.
{
  const r = await drive({ checks: G, findings: G_FINDING.replace("LOW", "HIGH") });
  assert(
    r.ready.length === 1,
    `(L2b) an unproven HIGH: the PR is marked ready (${r.ready.length})`,
  );
  assert(
    r.listed[0]?.includes("HIGH unproven") === true,
    `(L2b) an unproven HIGH: the PR lists it (${r.listed.join()})`,
  );
  assert(
    r.listed[0]?.includes("not an established fault") === true &&
      r.listed[0]?.includes("a is 2") === true,
    `(L2b) an unproven HIGH: the PR says it is not proven and keeps the whole claim (${r.listed.join()})`,
  );
  const review = r.steps.find((s) => s.state === "review")?.outcome;
  assert(
    review?.directUnproven?.[0]?.claim === "a is 2" &&
      review?.directUnproven?.[0]?.why.includes("passed"),
    `(L2b) an unproven HIGH: the review keeps the durable disclosure row (${JSON.stringify(review?.directUnproven)})`,
  );
  assert(r.routed === "ci", `(L2b) an unproven HIGH: review routes to ci (${String(r.routed)})`);
  assert(
    mergedCertified(r),
    `(L2b) an unproven HIGH: the certified head is merged (${JSON.stringify(r.outcome)})`,
  );
}

// A throw after the proof review returned still has to leave its durable rows for the engine.
{
  let progress: Partial<Outcome> = {};
  const previousSwitch = process.env[SWITCH];
  process.env[SWITCH] = "1";
  const r = await run({
    checks: G,
    findings: G_FINDING.replace("LOW", "HIGH"),
    over: {
      readyPr: async () => {
        throw new Error("ready failed after the proof review");
      },
    },
    onCtx: (ctx) => {
      gated()(ctx);
      const published = ctx.steps.find((step) => step.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
      ctx.noteProgress = (fields) => {
        progress = { ...progress, ...fields };
      };
    },
  });
  assert(
    r.threw?.message.includes("ready failed after the proof review") === true &&
      progress.directUnproven?.[0]?.claim === "a is 2",
    `(L2b) a mark-ready throw keeps the proof review's unproven row (${r.threw?.message}; ${JSON.stringify(progress.directUnproven)})`,
  );
  if (previousSwitch === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = previousSwitch;
}

// The PR-ready comment also carries an earlier round's unproven row, not just the current reply.
{
  let listed = "";
  const previousSwitch = process.env[SWITCH];
  process.env[SWITCH] = "1";
  const earlier = {
    key: "7:review:9",
    state: "review",
    startedAt: 1,
    endedAt: 2,
    outcome: {
      kind: "done",
      directUnproven: [
        {
          severity: "LOW",
          claim: "earlier unproven claim",
          check: "proof-checks/old.sh",
          why: "the old check passed",
        },
      ],
    },
  } as Step;
  const r = await run({
    checks: G,
    findings: G_FINDING.replace("LOW", "HIGH"),
    over: {
      readyPr: async (_repo, _pr, note) => {
        listed = note;
      },
    },
    onCtx: (ctx) => {
      gated()(ctx);
      ctx.steps.push(earlier);
      const published = ctx.steps.find((step) => step.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
    },
  });
  assert(
    r.outcome?.kind === "done" &&
      listed.includes("earlier unproven claim") &&
      listed.includes("a is 2") &&
      listed.includes("NOT PROVEN"),
    `(L2b) the PR-ready comment retains earlier and current unproven rows (${listed})`,
  );
  if (previousSwitch === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = previousSwitch;
}

// (E) the arrival gate agrees with `land`: a certified direct head earns the merge only when nothing
// withholds it, and a weakened test that the roster rule refuses never does.
{
  const ci: Step = { key: "7:ci:0", state: "ci", startedAt: 4, outcome: { kind: "green" } };
  const earned = (r: Land) =>
    engineFacts.landEarned({ ...r.run, steps: [...r.steps, ci] } as LeanRun);
  assert(
    earned(await drive({})),
    "(E) a clean certified direct head earns the merge at the arrival gate",
  );
  const red = await drive({
    onCtx: gated({
      roster: { total: 3, failed: 0, baseVersionRed: 1, editedFiles: ["t_test.sh"] },
    }),
  });
  assert(!earned(red), "(E) a weakened edited test whose base version is red does not earn the merge");
  const beside = await drive({
    onCtx: gated({
      roster: { total: 3, failed: 1, baseVersionRed: 0, editedFiles: ["t_test.sh"] },
    }),
  });
  assert(
    beside.routed === "ci" && mergedCertified(beside) && earned(beside),
    `(E) an edited test beside a test that fails at the base too lands (${String(beside.routed)})`,
  );
}

// (L3) land's own refusals on a clean certificate: CI red, and the merge grant off.
for (const [name, opts, cause] of [
  ["(3) CI red", { failing: ["build"] }, "checks failing"],
  ["(4) merge grant off", { autoMerge: false }, "autoMerge"],
] as [string, Opts, string][]) {
  const r = await drive({}, opts);
  const reason = r.outcome?.reason ?? "";
  assert(r.calls.length === 0, `(L3) ${name}: no merge was attempted`);
  assert(
    r.outcome?.kind === "refused" && reason.includes(cause),
    `(L3) ${name}: land refuses, naming ${cause} (${reason})`,
  );
}

// (L4) --merge with autoMerge absent: a certified head lands on the caller's grant.
{
  const r = await drive({}, { autoMerge: "absent", callerMerge: true });
  assert(
    mergedCertified(r),
    `(L4) --merge and no autoMerge: the certified head lands (${JSON.stringify(r.outcome)})`,
  );
}

// (L5) switch off: today's behaviour, a draft handed back, nothing marked ready, nothing merged.
delete process.env[SWITCH];
{
  const r = await drive({});
  assert(r.ready.length === 0, "(L5) switch off: the PR is not marked ready");
  assert(
    r.routed === "handback",
    `(L5) switch off: a clean direct review hands back (${String(r.routed)})`,
  );
  assert(r.calls.length === 0, "(L5) switch off: nothing merges");
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-land");

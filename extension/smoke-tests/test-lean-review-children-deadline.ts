#!/usr/bin/env bun
import { VERDICT_REASK_BOUND_MS } from "../src/adversarial-verdict-reask-constants.ts";
/**
 * #2755 — under a live deadline no review child is killed later than deadline + handoff allowance.
 *
 * The review step armed its child bound ONCE, at step entry, and every child then started its own
 * timer: a lens (30 min cap, 10 min grace) or the fixer (20 min) sent just before the step's reserve
 * (deadline − 23 min) carried a bound measured from minute 1 and was killed up to deadline + 16 min,
 * past the outer wall. Each dispatch now takes min(its own cap, what the deadline leaves at THAT
 * dispatch), as build and specify do (#2753).
 *
 * What a row reads is the pair the child was handed — bound and grace — whose sum IS where its kill
 * lands from the dispatch instant (`lib/lean-step-bound-arms.ts`). The step is the real one; the
 * children are stubs that record their arms and move the clock to where the case says.
 *
 * Offline: real temp repos, stubbed children, no model, no token.
 */
import {
  type ReaskOutcome,
  type VerdictReaskFn,
  reaskRoundOnce,
} from "../src/adversarial-verdict-reask.ts";
import type { BudgetArms, BudgetOpts } from "../src/lean/step-budget.ts";
import { adversarialChildBoundMs } from "../src/review-bounds.ts";
import { childBoundGraceMs, lensChildBoundMs } from "../src/spawn-child-bound.ts";
import { withEnv } from "./lib/env-scope.ts";
import { REGRESSION_CHECK, direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cfg, ctxWithPr } from "./lib/lean-review-bound-fixtures.ts";
import {
  BRANCH,
  blockingFinding,
  cleanupRoots,
  depsWith,
  fixerThatCommits,
  lensRoundFor,
  lensRoundWith,
  makeRepo,
  parsedRound,
  result,
  runStep,
  setup,
} from "./lib/lean-review-fixtures.ts";
import { ALLOWANCE_MS, panelEnv } from "./lib/lean-step-bound-arms.ts";

const { assert, failures } = makeAssert();
const MIN = 60_000;
const START = 1_700_000_000_000;
const DEADLINE = START + 150 * MIN;
/** Just outside the step's reserve (allowance + 15 min): the clock still lets a child be sent. */
const lateFor = (allowance: number): number => DEADLINE - allowance - 16 * MIN;

interface Armed {
  at: number;
  bound?: number;
  grace?: number;
  /** What `deadlineKillMs` said at the dispatch: the line a grace-less follow-up (the re-ask) gets. */
  reask?: number;
}

/** Where a child armed with `a` is killed, from its dispatch: its bound plus its grace. */
/** `cap` is the child's own knob, or undefined: none ships by default since #2759. */
function killAt(a: Armed | undefined, cap: number | undefined): number {
  if (a === undefined) return Number.POSITIVE_INFINITY;
  return (
    a.at +
    Math.min(cap ?? Number.POSITIVE_INFINITY, a.bound ?? Number.POSITIVE_INFINITY) +
    (a.grace ?? childBoundGraceMs())
  );
}

/** Read the arms the way the real seams do — one `opts` read, at the dispatch. */
function armsOf(at: number, budget: BudgetArms): Armed {
  const o: BudgetOpts = budget.opts;
  const reask = o.deadlineKillMs?.();
  return {
    at,
    bound: o.childBoundMs,
    grace: o.childBoundGraceMs,
    ...(reask === undefined ? {} : { reask }),
  };
}

/** One review step that reaches a fix wave: pass 1 blocks, then the clock jumps to `late`, so the
 *  fixer, the re-review lens and the re-review gate are all sent there. */
async function reviewWave(opts: {
  deadlineMs?: number;
  minutes: number;
  late: number;
  allowance?: number;
}) {
  const { repoRoot, baseSha } = makeRepo();
  await setup({ repoRoot, baseSha, branch: BRANCH, feature: "export const f = 1;\n" });
  let t = START;
  const lens: Armed[] = [];
  const gate: Armed[] = [];
  const fixer: Armed[] = [];
  const budgets: BudgetArms[] = [];
  const commit = fixerThatCommits("deadline-2755");
  const ctx = ctxWithPr(repoRoot, baseSha, BRANCH, {
    startedAt: START,
    now: () => t,
    ...(opts.deadlineMs === undefined ? {} : { deadlineMs: opts.deadlineMs }),
  });
  const env = panelEnv({ PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: String(opts.allowance ?? ALLOWANCE_MS) });
  const run = await withEnv(env, () =>
    runStep(
      ctx,
      depsWith({
        loadConfig: async () => cfg(opts.minutes),
        adversarial: async (a) => {
          gate.push(armsOf(t, a.budget));
          budgets.push(a.budget);
          return result({
            loopOutcome: "approved",
            adversarialRounds: parsedRound("APPROVED"),
          });
        },
        lens: async (a) => {
          lens.push(armsOf(t, a.budget));
          budgets.push(a.budget);
          if (a.wave === "fix") return lensRoundFor(a, "ISSUES_FOUND", []);
          // Pass 1 worked until just before the reserve, and blocked.
          t = opts.late;
          return lensRoundWith("CRITICAL_ISSUES_FOUND", [blockingFinding()]);
        },
        dispatch: async (spec, o) => {
          fixer.push({ at: t, bound: o.childBoundMs, grace: o.childBoundGraceMs });
          return commit(spec);
        },
      }),
    ),
  );
  return { ...run, lens, gate, fixer, budgets };
}

// ── (a) the lens: a re-review lens sent at deadline − 24 min ends by deadline + allowance ──
// ── (b) the fixer: sent at the same instant, the same line ──
// ── (c) the adversarial re-review gate: the same line ──
// Twice: at the shipped 8 min allowance (deadline − 24 min), and at 5 min, where the fixer's 20 min
// and full grace also overrun the line.
for (const allowance of [ALLOWANCE_MS, 5 * MIN]) {
  const LATE = lateFor(allowance);
  const line = DEADLINE + allowance;
  const at = `deadline − ${String((DEADLINE - LATE) / MIN)} min`;
  const r = await reviewWave({ deadlineMs: DEADLINE, minutes: 0, late: LATE, allowance });
  assert(
    r.threw === undefined && r.outcome?.kind === "fixed",
    `precondition: the step reached its re-review (${r.threw?.message ?? r.outcome?.kind})`,
  );
  const lensLate = r.lens.find((a) => a.at === LATE);
  const lensKill = killAt(lensLate, lensChildBoundMs());
  assert(
    lensLate !== undefined && lensKill <= line,
    `(a) a lens sent at ${at} is killed by deadline + allowance (kill ${String((lensKill - DEADLINE) / MIN)} min past the deadline; allowance ${String(allowance / MIN)})`,
  );
  const fixKill = killAt(r.fixer[0], undefined);
  assert(
    r.fixer[0]?.at === LATE && fixKill <= line,
    `(b) the fixer sent at ${at} is killed by deadline + allowance (kill ${String((fixKill - DEADLINE) / MIN)} min past the deadline)`,
  );
  const gateLate = r.gate.find((a) => a.at === LATE);
  const gateKill = killAt(gateLate, adversarialChildBoundMs());
  assert(
    gateLate !== undefined && gateKill <= line,
    `(c) the re-review gate sent at ${at} is killed by deadline + allowance (kill ${String((gateKill - DEADLINE) / MIN)} min past the deadline)`,
  );
  assert(
    gateLate?.reask !== undefined && LATE + gateLate.reask <= line,
    `(d) the gate's loop is handed the line its verdict re-ask may not outlive (${String(gateLate?.reask)})`,
  );
  // The first lens, sent at the step's start, has no cap of its own since #2759 (it was 30 min):
  // the deadline alone bounds it, and still lands its kill inside the line.
  assert(
    r.lens[0]?.at === START && killAt(r.lens[0], lensChildBoundMs()) <= line,
    `(a) a lens sent with room to spare is bounded by the deadline alone (${JSON.stringify(r.lens[0])})`,
  );
}

// ── (d) the re-ask: a reviewer's verdict follow-up is bounded by what the deadline leaves ──
{
  const asked: number[] = [];
  const reask: VerdictReaskFn = async (a) => {
    asked.push(a.boundMs);
    return { ok: false, reason: "no-answer" } satisfies ReaskOutcome;
  };
  const adv = {
    role: "adversarial-developer",
    ok: true,
    text: "",
    toolUses: [],
    ms: 1,
    exitCode: 0,
    transcriptPath: "/t.jsonl",
  };
  const tally = { accumulateUsageOnly: () => {} };
  await reaskRoundOnce(adv, 1, tally, { verdictReask: reask, deadlineKillMs: () => 60_000 });
  await reaskRoundOnce(adv, 1, tally, { verdictReask: reask });
  assert(
    asked[0] === 60_000 && asked[1] === VERDICT_REASK_BOUND_MS,
    `(d) the re-ask takes min(its cap, what the deadline leaves), and its cap alone with no deadline (${JSON.stringify(asked)})`,
  );
}

// ── (e) the proof reviewer: sent at deadline − 24 min, killed by deadline + allowance ──
{
  let armed: Armed | undefined;
  const r = await withEnv(panelEnv(), () =>
    direct(
      async (spec, o) => {
        armed = { at: lateFor(ALLOWANCE_MS), bound: o.childBoundMs, grace: o.childBoundGraceMs };
        return reviewer({ "proof-checks/a.sh": REGRESSION_CHECK }, "REVIEW: DONE")(spec);
      },
      undefined,
      {},
      () => {},
      (ctx) => {
        ctx.run.deadlineMs = DEADLINE;
        ctx.now = () => lateFor(ALLOWANCE_MS);
      },
    ),
  );
  const kill = killAt(armed, adversarialChildBoundMs());
  assert(
    armed !== undefined && kill <= DEADLINE + ALLOWANCE_MS,
    `(e) the proof reviewer sent at deadline − 24 min is killed by deadline + allowance (kill ${String((kill - DEADLINE) / MIN)} min past the deadline; ${r.outcome?.kind ?? r.threw?.message})`,
  );
}

// ── (f) no deadline: every child's arms are the step's own, byte for byte ──
{
  const r = await reviewWave({ minutes: 45, late: START + 10 * MIN });
  const all = [...r.lens, ...r.gate];
  assert(
    r.outcome?.kind === "fixed" &&
      all.length === 4 &&
      all.every((a) => a.bound === 45 * MIN && a.grace === undefined && a.reask === undefined) &&
      r.fixer.length === 1 &&
      // #2759 — no 20-minute fixer cap: the row bounds the fixer as it bounds every child.
      r.fixer[0]?.bound === 45 * MIN &&
      r.fixer[0]?.grace === undefined,
    `(f) with no deadline the row bounds every child and no grace travels (${JSON.stringify({ lens: r.lens, gate: r.gate, fixer: r.fixer, kind: r.outcome?.kind, threw: r.threw?.message })})`,
  );
  assert(
    r.budgets.every((b) => b === r.budgets[0]) &&
      Object.getOwnPropertyDescriptor(r.budgets[0] ?? {}, "opts")?.get === undefined,
    "(f) with no deadline every child is handed the ONE arm the step armed at entry, a plain object",
  );
}

cleanupRoots();
process.exit(failures());

/**
 * lean-direct-proof-review — on a direct-only run, `review` is ONE test-grounded reviewer whose
 * checks the driver runs, report-only.
 *
 * pi-ab-bench c45: on direct heads the adversarial pass plus six lenses (7 children on a clean pass,
 * up to ~20 when it blocked) read text only, never ran code, cost 22-89% of a cell's wall at ~5x
 * tokens, and helped no cell. With `PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW` on (the shipped default),
 * a direct-only run's review is replaced by:
 *
 *  1. ONE reviewer child (`FIXER_ROLE`, because the seat must write its checks and the adversarial
 *     role cannot write; its wall clock is the adversarial reviewer's own `adversarialChildBoundMs`,
 *     tightened by the step's armed budget), in a SCRATCH worktree detached at the head — never the
 *     run's worktree — briefed with the problem and criteria, the range `base..head` and the direct
 *     step's own gate record, and told to write one check per finding and reply in a fixed grammar;
 *  2. the DRIVER running each check (`lean-direct-proof-review-checks.ts`) in that tree, reset to the
 *     head with only the checks laid back on top;
 *  3. a verdict: no proven CRITICAL is `done` (the head ships; every finding is disclosed on the
 *     reason, proven or not, with why); a proven CRITICAL is the report-only handback, the `error`
 *     the engine already routes there; an unreadable reply, a failed child, or a budget or clock stop
 *     is `review incomplete`, also an `error`, with a non-empty `reason` — never `done`.
 *
 * Every arm's reason carries `findings=N proven=P provenCritical=C selfReview=true`: the reviewer is
 * the builder's model family, which a reading of its precision must know. The scratch tree is removed
 * on every arm; nothing it holds reaches the branch. Off (`"0"`), `review` runs as before. Only `"0"`
 * turns it off; read when the review step starts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { neutraliseEvidence } from "./comment-evidence.ts";
import {
  PROOF_MAX_FINDINGS,
  type ProofFinding,
  type ProofVerdict,
  parseProofReply,
  proofCheckEnv,
  proveFinding,
} from "./lean-direct-proof-review-checks.ts";
import { proofReviewPrompt } from "./lean-direct-proof-review-prompt.ts";
import { headSnapshot } from "./lean-direct-proof-review-tree.ts";
import { isDirectOnlyRun, leanDirectReviewEnabled } from "./lean-direct-review-switch.ts";
import { armsStepBudget, stepDispatchArms } from "./lean-step-bound.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { stepBound } from "./lean/review-bound.ts";
import { fixWriteFence } from "./lean/review-deps.ts";
import { assertReviewEntry } from "./lean/review-entry.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import { reviewedHead } from "./lean/review-git.ts";
import { removeWorktree } from "./lean/review-tree.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { specifyBranch } from "./lean/specify-tree.ts";
import { DISPATCHES_MAX_ROWS } from "./lean/state-dispatches.ts";
import type { Outcome } from "./lean/state.ts";
import {
  type DispatchUsageRow,
  FIXER_ROLE,
  budgetFor,
  budgetSentence,
  dispatchUsageRow,
} from "./lean/step-budget.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import { worktreePath } from "./worktree.ts";

/** Whether a direct-only run's review is the one proof reviewer. Only `"0"` turns it off. */
export function leanDirectProofReviewEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW !== "0";
}

/** How much of the findings' disclosure one reason line carries. */
const DISCLOSURE_MAX = 1500;

type Judged = { finding: ProofFinding; verdict: ProofVerdict };

/** The record a bench reads off every arm's reason. */
function telemetry(judged: readonly Judged[], total: number): string {
  const proven = judged.filter((j) => j.verdict.proven);
  const critical = proven.filter((j) => j.finding.severity === "CRITICAL");
  return `findings=${String(total)} proven=${String(proven.length)} provenCritical=${String(critical.length)} selfReview=true`;
}

function disclosure(judged: readonly Judged[]): string {
  if (judged.length === 0) return "";
  const rows = judged.map(({ finding: f, verdict: v }) =>
    v.proven
      ? `${f.severity} proven: ${f.claim} (${f.check})`
      : `${f.severity} unproven (${v.why}): ${f.claim} (${f.check})`,
  );
  return `; DISCLOSED: ${neutraliseEvidence(rows.join(" / ")).slice(0, DISCLOSURE_MAX)}`;
}

/**
 * The review step on a direct-only run with the switch on, or `undefined` for every other run, which
 * `review.ts` then reviews as before.
 */
export async function directProofReview(
  ctx: HandlerCtx,
  deps: ReviewDeps,
): Promise<Outcome | undefined> {
  if (!leanDirectProofReviewEnabled() || !leanDirectReviewEnabled() || !isDirectOnlyRun(ctx.steps))
    return undefined;
  const { repoRoot, issue } = ctx;
  const branch = specifyBranch(ctx.run.branch, issue);
  const base = ctx.run.baseSha;
  await assertReviewEntry({ repoRoot, branch, base, exec: deps.exec });
  const config = await deps.loadConfig(repoRoot, base).catch((err: unknown) => {
    throw new ReviewInfraError(`could not load the project config: ${(err as Error).message}`);
  });
  const issueBody = await deps.fetchIssueBody(repoRoot, issue).catch((err: unknown) => {
    throw new ReviewInfraError(`could not read the issue: ${(err as Error).message}`);
  });
  const rows: DispatchUsageRow[] = [];
  const head = await reviewedHead(deps, repoRoot, branch, rows);
  const minutes = budgetFor(config, "review")?.minutes ?? 0;
  let judged: Judged[] = [];
  let total = 0;
  const cost = (): Partial<Outcome> =>
    rows.length === 0 ? {} : { dispatches: rows.slice(-DISPATCHES_MAX_ROWS) };
  // The engine's error route, RETURNED rather than thrown so the record keeps a reason and the rows.
  const handback = (message: string): Outcome => ({
    kind: "error",
    message,
    reason: `${message}; ${telemetry(judged, total)}${disclosure(judged)}`,
    ...cost(),
  });
  const incomplete = (why: string): Outcome => handback(`review incomplete: ${why}`);
  const stopped = (): string | undefined => {
    const stop = stepBound(ctx, minutes, ctx.now());
    return stop.live ? (stop.reason ?? "the review step's clock stopped it") : undefined;
  };
  const early = stopped();
  if (early !== undefined) return incomplete(early);

  const budget = armsStepBudget(
    budgetFor(config, "review"),
    stepDispatchArms(ctx, minutes * 60_000, "review"),
  );
  const scratch = worktreePath(repoRoot, `lean-${String(issue)}-proof-${String(ctx.now())}`);
  // A crashed attempt at the same path is cleared first; a fresh path needs nothing.
  if (existsSync(scratch)) await removeWorktree(deps, repoRoot, scratch);
  if (
    (await gitQuiet(deps.exec, repoRoot, ["worktree", "add", "--detach", scratch, head])) ===
    undefined
  )
    throw new ReviewInfraError(`could not make the proof review's scratch tree at ${head}`, rows);
  const before = await headSnapshot(deps, repoRoot, issue, branch);
  const moved = async (): Promise<string | undefined> => {
    const now = await headSnapshot(deps, repoRoot, issue, branch);
    return now === before ? undefined : `the head moved (before: ${before}; after: ${now})`;
  };
  const checkEnv = proofCheckEnv();
  try {
    const { childBoundMs: budgetBoundMs, ...arms } = budget.opts;
    const directVerify = [...ctx.steps]
      .reverse()
      .find((s) => s.state === "direct" && s.outcome?.kind === "delivered")?.outcome?.directVerify;
    let result: Awaited<ReturnType<ReviewDeps["dispatch"]>>;
    try {
      result = await deps.dispatch(
        {
          role: FIXER_ROLE,
          cwd: scratch,
          prompt: proofReviewPrompt({ issue, issueBody, run: ctx.run, base, head, directVerify }),
        },
        {
          childBoundMs: Math.min(
            budgetBoundMs ?? Number.POSITIVE_INFINITY,
            adversarialChildBoundMs(),
          ),
          writeFence: fixWriteFence(scratch, repoRoot, issue),
          ...arms,
        },
      );
    } catch (err) {
      throw new ReviewInfraError(
        `the proof reviewer could not be started: ${(err as Error)?.message ?? String(err)}`,
        rows,
      );
    }
    rows.push(dispatchUsageRow(result));
    const fired = budget.fired(result);
    if (fired !== undefined) return incomplete(budgetSentence("review", fired));
    if (!result.ok || result.killCause !== undefined || result.errorStop !== undefined)
      return incomplete(
        `the proof reviewer failed (${result.killCause ?? result.errorStop ?? `exit ${String(result.exitCode)}`})`,
      );
    const afterChild = await moved();
    if (afterChild !== undefined) return incomplete(afterChild);
    const reply = parseProofReply(result.text ?? "");
    if (!reply.ok) return incomplete(`the reviewer's reply was unreadable: ${reply.why}`);
    total = reply.findings.length;

    // The checks run at the HEAD: whatever else the reviewer changed or committed in the scratch tree
    // is reset away and only the named check files are laid back.
    const checks = new Map<string, Buffer>();
    for (const f of reply.findings)
      try {
        checks.set(f.check, readFileSync(path.resolve(scratch, f.check)));
      } catch {
        // A check that is not there is judged unproven by `proveFinding`.
      }
    if ((await gitQuiet(deps.exec, scratch, ["reset", "-q", "--hard", head])) === undefined)
      throw new ReviewInfraError(`could not reset the scratch tree to ${head}`, rows);
    for (const [rel, bytes] of checks) {
      const abs = path.resolve(scratch, rel);
      if (!abs.startsWith(`${scratch}${path.sep}`)) continue;
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, bytes);
    }
    for (const [i, finding] of reply.findings.entries()) {
      const clock = stopped();
      if (clock !== undefined) return incomplete(clock);
      const verdict =
        i < PROOF_MAX_FINDINGS
          ? await proveFinding(scratch, finding, { env: checkEnv.env })
          : { proven: false, why: `over the cap of ${String(PROOF_MAX_FINDINGS)} checks, not run` };
      judged = [...judged, { finding, verdict }];
    }
    const afterChecks = await moved();
    if (afterChecks !== undefined) return incomplete(afterChecks);
    const critical = judged.find((j) => j.verdict.proven && j.finding.severity === "CRITICAL");
    if (critical !== undefined)
      return handback(
        `review blocked the direct head (proven CRITICAL: ${neutraliseEvidence(critical.finding.claim).slice(0, 200)} — ${critical.finding.check}); report only, no fix wave on this route`,
      );
    return {
      kind: "done",
      reason: `direct proof review at ${head.slice(0, 12)}: no proven CRITICAL; ${telemetry(judged, total)}${disclosure(judged)}`,
      ...cost(),
    };
  } finally {
    checkEnv.dispose();
    await removeWorktree(deps, repoRoot, scratch);
  }
}

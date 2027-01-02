/**
 * lean-direct-adopt-gate — the reads an ADOPTED head needs that no direct head needs (#3041).
 *
 * A direct head arrives with its own records: the `direct` step loaded the project's config at the
 * base, read the issue, and ran the gate over the bytes it delivered, and the certificate reads
 * those records. An adopted head has no such step — the step that would have run the gate resets
 * the worktree to the base, which would throw the adopted bytes away — so an adoption that could
 * produce no executed evidence of its own could never earn the merge. This module owns the reads
 * an adoption owes and a direct run already carries: it loads the config and reads the issue for
 * the review it feeds, and it runs, once per review, the ordinary direct gate over the run's own
 * worktree at the head the review judged. The review hands the records to the certificate as facts
 * of its own review. The gate record is what the legs EXECUTED: verdict, roster, command maps, and
 * its own `verifiedHead`, which the certificate's sha equality then measures. A run whose tree the
 * legs could not run gets the refusal the legs themselves record (`unknown`), which withholds —
 * the certificate's rules are untouched here: no cause is relaxed and no reading is carried in.
 */
import { type DirectVerifyRecord, buildDirectVerify } from "./lean-direct-fields.ts";
import { isAdoptedRun } from "./lean-direct-review-switch.ts";
import { directVerifyOutcome } from "./lean-direct-verify.ts";
import { isUnprepared, runConfig } from "./lean-unprepared.ts";
import type { WorkConfig } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import { specifyBranch } from "./lean/specify-tree.ts";
import { isVerifyDeadlineBoundError } from "./verify-deadline-bound.ts";

/** The gate's ctx in the ordinary shape: the run's facts, at the head the review judged. */
const gateCtx = (ctx: HandlerCtx) => ({
  repoRoot: ctx.repoRoot,
  issue: ctx.issue,
  run: {
    branch: specifyBranch(ctx.run.branch, ctx.issue),
    baseSha: ctx.run.baseSha,
    deadlineMs: ctx.run.deadlineMs,
    ...(ctx.run.derivedSpec === undefined ? {} : { derivedSpec: ctx.run.derivedSpec }),
    notConfigured: isUnprepared(ctx.steps),
  },
  now: ctx.now,
  // Already inside review, and the handback is all that follows: the allowance alone.
  reserveMs: 0,
});

/**
 * Run the direct gate over the head, the review's own executed reading of the bytes it judged.
 * Ordinary gate failures become the `unknown` refusal their legs record, and an `unknown` withholds
 * the certificate like any other refusal. A verify deadline bound remains infrastructure and
 * propagates. The review takes it through
 * {@link preChildReads}, the one pre-child read the adoption owes.
 */
async function adoptGateRun(ctx: HandlerCtx, deps: ReviewDeps): Promise<DirectVerifyRecord> {
  const read = await directVerifyOutcome(gateCtx(ctx), {
    exec: deps.exec,
    loadConfig: deps.loadConfig,
    fetchIssueBody: deps.fetchIssueBody,
  }).catch((err: unknown) => {
    if (isVerifyDeadlineBoundError(err)) throw err;
    return {
      verdict: "unknown" as const,
      reason: `the adopted head's gate could not run: ${(err as Error)?.message ?? String(err)}`,
    };
  });
  return buildDirectVerify(read);
}

/** What the review reads before any child is bought: its config, its issue body, and for an
 * adoption the executed gate record the run does not otherwise carry. */
export type PreChildReads = {
  config: WorkConfig;
  issueBody: string;
  gateRun?: DirectVerifyRecord;
};

/**
 * The reads every review step makes before it buys a child: the config at the base (run through
 * {@link runConfig}, the same reading the direct step's config gets) and the issue body, the
 * review's one forge read. A read that cannot be made is the same infra refusal the review's other
 * reads raise. For an adoption it also runs the gate (#3041) — an adopted head has no `direct`
 * step to carry them, and a head no gate of this run executed can only withhold: a run that ends
 * before the reviewer answers has no certificate, and owes no record of a gate it never judged the
 * head of. A direct run gets no `gateRun`: its reading lives on its `direct` step and answers first.
 */
export async function preChildReads(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  base: string,
): Promise<PreChildReads> {
  const read = await deps.loadConfig(ctx.repoRoot, base).catch((err: unknown) => {
    throw new ReviewInfraError(`could not load the project config: ${(err as Error).message}`);
  });
  const issueBody = await deps.fetchIssueBody(ctx.repoRoot, ctx.issue).catch((err: unknown) => {
    throw new ReviewInfraError(`could not read the issue: ${(err as Error).message}`);
  });
  const config = runConfig(ctx.steps, read);
  if (!isAdoptedRun(ctx.steps)) return { config, issueBody };
  return { config, issueBody, gateRun: await adoptGateRun(ctx, deps) };
}

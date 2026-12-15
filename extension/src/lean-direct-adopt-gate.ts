import { buildDirectVerify } from "./lean-direct-fields.ts";
import { directVerifyOutcome } from "./lean-direct-verify.ts";
import { isUnprepared } from "./lean-unprepared.ts";
/**
 * lean-direct-adopt-gate — the executed gate reading an ADOPTED head certifies on (#3041).
 *
 * A direct head arrives with its own gate record: the `direct` step ran the project's gate over the
 * bytes it delivered, and the certificate reads that record. An adopted head has no such step — the
 * step that would have run it resets the worktree to the base, which would throw the adopted bytes
 * away — so an adoption that could produce no executed evidence of its own could never earn the
 * merge. This module runs, once per review, the ordinary direct gate over the run's own worktree at
 * the head the review judged, and the review hands the record to the certificate as facts of its
 * own review. The record is what the legs EXECUTED: verdict, roster, command maps, and its own
 * `verifiedHead`, which the certificate's sha equality then measures. A run whose tree the legs
 * could not run gets the refusal the legs themselves record (`unknown`), which withholds — the
 * certificate's rules are untouched here: no cause is relaxed and no reading is carried in.
 */
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { specifyBranch } from "./lean/specify-tree.ts";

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
  // Already inside review, and the handback is all that follows: the allowance alone — the same
  // reserve a proof-fix round's gate takes, for the same reason.
  reserveMs: 0,
});

/**
 * Run the direct gate over `head`, the review's own executed reading of the bytes it judged.
 * Never throws: a gate the harness could not run is the `unknown` refusal its legs record, and an
 * `unknown` withholds the certificate like any other refusal.
 */
export async function adoptGateRun(
  ctx: HandlerCtx,
  deps: ReviewDeps,
): Promise<ReturnType<typeof buildDirectVerify>> {
  const read = await directVerifyOutcome(gateCtx(ctx), {
    exec: deps.exec,
    loadConfig: deps.loadConfig,
    fetchIssueBody: deps.fetchIssueBody,
  }).catch((err: unknown) => ({
    verdict: "unknown" as const,
    reason: `the adopted head's gate could not run: ${(err as Error)?.message ?? String(err)}`,
  }));
  return buildDirectVerify(read);
}

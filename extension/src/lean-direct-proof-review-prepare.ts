/**
 * lean-direct-proof-review-prepare — the review step's non-child setup and its optional skip arm.
 * This module reads the switch first, performs entry legality, then reads the config/head facts and
 * records the measurement arm once before returning a skipped outcome; no scratch tree or proof check
 * is opened on that arm.
 */
import { preChildReads } from "./lean-direct-adopt-gate.ts";
import type { ProofFacts } from "./lean-direct-certificate-read.ts";
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import {
  DIRECT_REVIEW_SKIP_LAND_ENV,
  type DirectReviewSwitchedOff,
  directReviewSkipDisclosure,
  leanDirectReviewSkipLandingEnabled,
  readDirectProofReviewSwitch,
} from "./lean-direct-proof-review-switch.ts";
import { refsSnapshot } from "./lean-direct-proof-review-tree.ts";
import type { WorkConfig } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { assertReviewEntry } from "./lean/review-entry.ts";
import { reviewedHead } from "./lean/review-git.ts";
import { type Outcome, newestDecided } from "./lean/state.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";

export interface PreparedProofReview {
  config: WorkConfig;
  issueBody: string;
  gateRun?: DirectVerifyRecord;
  head: string;
  rows: DispatchUsageRow[];
  outcome?: Outcome;
}

/** Prepare the facts every review arm shares, or return the switch-skipped outcome. */
export async function prepareProofReview(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  facts: ProofFacts,
  branch: string,
  base: string,
): Promise<PreparedProofReview> {
  const { repoRoot, issue } = ctx;
  const current = ctx.steps.find((s) => s.key === ctx.stepKey);
  const recorded = current?.progress?.directReviewSwitchedOff;
  const recordedLanding =
    current?.progress?.directReviewSkipLanding ?? current?.outcome?.directReviewSkipLanding;
  const switchRead =
    recorded === undefined
      ? readDirectProofReviewSwitch()
      : {
          name: recorded.name,
          value: recorded.value,
          enabled: false,
        };
  const skipped: DirectReviewSwitchedOff | undefined = switchRead.enabled
    ? undefined
    : (recorded ?? { name: switchRead.name, value: "1" });
  const landing =
    skipped === undefined
      ? undefined
      : recorded !== undefined
        ? recordedLanding
        : ctx.run.callerMerge === "allowed" && leanDirectReviewSkipLandingEnabled()
          ? {
              name: DIRECT_REVIEW_SKIP_LAND_ENV,
              value: "1" as const,
              operatorDecision: "allowed" as const,
            }
          : undefined;
  if (skipped !== undefined) {
    facts.switchedOff = skipped;
    if (recorded === undefined)
      ctx.noteProgress?.({
        directReviewSwitchedOff: skipped,
        ...(landing === undefined ? {} : { directReviewSkipLanding: landing }),
      });
  }
  await assertReviewEntry({ repoRoot, branch, base, exec: deps.exec });
  const { config, issueBody, gateRun } = await preChildReads(ctx, deps, base, switchRead.enabled);
  const rows: DispatchUsageRow[] = [];
  const head = await reviewedHead(deps, repoRoot, branch, rows);
  Object.assign(facts, { head, issueBody, autoMerge: config.autoMerge });
  if (gateRun !== undefined) facts.gateRun = gateRun;
  // A head an earlier attempt of this step pushed, and may have died before saving.
  const saved = ctx.steps.find((s) => s.key === ctx.stepKey)?.progress?.directMoved?.head;
  if (head !== (saved ?? newestDecided(ctx.steps, "direct")?.outcome?.directHead))
    ctx.noteProgress?.({ directMoved: { head } });
  if (skipped !== undefined) {
    const before = await refsSnapshot(deps, repoRoot, issue);
    facts.origin = before.get(`origin refs/heads/${branch}`);
    return {
      config,
      issueBody,
      gateRun,
      head,
      rows,
      outcome: {
        kind: "done",
        reason: directReviewSkipDisclosure(skipped),
        directReviewSwitchedOff: skipped,
        ...(landing === undefined ? {} : { directReviewSkipLanding: landing }),
      },
    };
  }
  return { config, issueBody, gateRun, head, rows };
}

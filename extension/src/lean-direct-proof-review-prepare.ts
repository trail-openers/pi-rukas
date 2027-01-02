/**
 * lean-direct-proof-review-prepare — the review step's non-child setup and optional skip arm.
 * The switch is read first, entry legality still runs, and a skip returns before a scratch tree or
 * proof check is opened. The arm and any separate landing decision are saved as write-ahead state.
 */
import { preChildReads } from "./lean-direct-adopt-gate.ts";
import type { ProofFacts } from "./lean-direct-certificate-read.ts";
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import { earlierBlocking } from "./lean-direct-proof-recheck.ts";
import {
  DIRECT_REVIEW_SKIP_LAND_ENV,
  type DirectReviewSkipLanding,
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
  const recorded =
    current?.progress?.directReviewSwitchedOff ?? current?.outcome?.directReviewSwitchedOff;
  const recordedLanding =
    current?.progress?.directReviewSkipLanding ?? current?.outcome?.directReviewSkipLanding;
  const switchRead = readDirectProofReviewSwitch(recorded);
  const skipped: DirectReviewSwitchedOff | undefined = switchRead.enabled
    ? undefined
    : (recorded ?? { name: switchRead.name, value: "1" });
  let landing: DirectReviewSkipLanding | undefined;
  if (skipped !== undefined) {
    if (recorded !== undefined) landing = recordedLanding;
    else if (ctx.run.callerMerge === "allowed" && leanDirectReviewSkipLandingEnabled())
      landing = {
        name: DIRECT_REVIEW_SKIP_LAND_ENV,
        value: "1",
        operatorDecision: "allowed",
      };
  }
  if (skipped !== undefined) {
    // A skip cannot re-run an earlier repair check. Keep those proven rows as held rather than
    // forgetting them: the certificate must still withhold the head for finding-remaining.
    facts.judged = earlierBlocking(ctx.steps).map((row) => ({
      finding: {
        severity: row.severity,
        claim: row.claim,
        check: row.check,
        command: row.command,
        checkText: row.checkText,
      },
      verdict: {
        proven: true,
        ...(row.regression === undefined ? {} : { regression: row.regression }),
        why: "not re-checked: the proof review was switched off",
      },
    }));
    facts.directReviewSwitchedOff = skipped;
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
  const saved = current?.progress?.directMoved?.head;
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

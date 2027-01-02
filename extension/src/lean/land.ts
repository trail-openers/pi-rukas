/**
 * lean/land — the one irreversible act in a run, performed or refused.
 *
 * `machine.ts` lets exactly one edge into this state (`ci` + `green`) and
 * `engine.ts`'s arrival gate (`landEarned`) refuses an arrival whose direct
 * certificate or newest decided `ci` is not green. Neither is restated here — a second
 * copy of that judgement is the bloat this step exists to avoid. What is left is
 * the things only this step can observe:
 *
 *   1. **May it merge at all?** `landGrant` (`lean-land-grant.ts`): the caller, `.pi/work.json` at the run's
 *      `baseSha`, then the project's prose. A source that could not be READ refuses in its own words, since
 *      "declined" and "nobody could tell" send the operator to different files. A change to the rules
 *      themselves, or a PR not into the mainline, is held for a person whatever it answers (`landHold`).
 *   2. **Is it merging the head that was verified?** The head is the one the direct
 *      certificate covers (`landableHead`, `lean-direct-land.ts`). The forge's own merge
 *      evidence (`gatherMergeEvidence`) reports the head the CI verdict was read
 *      at, from the same read as `mergeStateStatus`; it must equal that head. Anything
 *      else → `refused`, naming both.
 *   3. **May this author's PR be landed at all?** Asked when `.pi/merge-authors` exists at the run's
 *      `baseSha`; absent, every author passes. The same shared function (`heldForMergeAuthor`, via
 *      `deps.checkAuthor`) the `/work` driver and the merge guard call. An author it does not list or the
 *      forge did not report, and a list that is unreadable or empty → `refused`. No override reaches it:
 *      a grant says that landing is permitted, not that this person's PR may be landed.
 *
 *   4. **Did a review finish on that head?** `landReviewRefusal` (`lean-land-review.ts`), asked once the
 *      grant stands and again right before the merge. A refusal puts the PR back to draft.
 *
 * The merge goes through the adapter's `prMerge`, which pins to the verified
 * head and refuses an unpinned call, and carries an explicit squash subject
 * (`landDeps()` builds it the way the driver builds its own commit title),
 * because the squash subject BECOMES the commit record on main and release-please
 * derives the version bump and changelog entry from it.
 *
 * The result is READ BACK: `merged` is a claim about the forge, not about the
 * call's return value. If the merge cannot be performed exactly and confirmed,
 * this step returns `refused` — never an approximation (no unpinned merge, no
 * method guess, no fallback). Only then does it read the issue and close an
 * open one. The forge channel posts a dedupe-marked comment naming the PR and
 * merge commit; the host channel deliberately closes without posting. If the
 * merge commit is unreadable on the forge channel, the issue stays open and
 * the backstop is retryable. A backstop failure is recorded on the merged
 * outcome, never turned into a refusal.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import type { IssueState } from "../forge-types.ts";
import { leanDirectLandEnabled } from "../lean-direct-land-switch.ts";
import { landableHead } from "../lean-direct-land.ts";
import { landGrant, landHold, otherTarget, sourceProblem } from "../lean-land-grant.ts";
import { heldForReview, landReviewRefusal } from "../lean-land-review.ts";
import { handoffChannel } from "../work-driver-handoff-channel.ts";
import type { MergeEvidence } from "../work-driver-merge-evidence.ts";
import { authorFromRead, evidenceAuthorRead } from "./../merge-guard-author.ts";
import type { HandlerCtx } from "./engine.ts";
import type { LandDeps } from "./land-deps.ts";
import { prNumberFromLog } from "./review-log.ts";
import { specifyBranch } from "./specify-tree.ts";
import type { Outcome } from "./state.ts";
import { oneLine } from "./text-fence.ts";

/** How often, and how many more times, a forge that is still working out mergeability is asked: 2 minutes. */
const UNKNOWN_WAIT_MS = 5_000;
const UNKNOWN_READS = 24;
const NO_OPEN_PR = "no open PR: the one this run published is closed or gone";

/**
 * The run's PR as the forge holds it now, or why it is not the verified head in a mergeable state. `waits`
 * is the one such state a person can end: every check of the head passed and the forge still says BLOCKED.
 */
async function verifiedPr(
  deps: Pick<LandDeps, "openPr" | "evidence" | "blocked" | "wait">,
  ctx: HandlerCtx,
  head: string,
): Promise<{ number: number; ev: MergeEvidence; waits?: string } | { why: string }> {
  const { repoRoot } = ctx;
  const number = await deps.openPr(repoRoot, prNumberFromLog(ctx.steps));
  if (number === undefined) return { why: NO_OPEN_PR };
  let ev = await deps.evidence(repoRoot, number);
  // UNKNOWN is no answer: the forge works mergeability out anew each time the target branch moves, which
  // another run's merge does seconds before this one. Asked again until it says something.
  for (let i = 0; i < UNKNOWN_READS && ev?.mergeStateStatus === "UNKNOWN" && deps.wait; i++) {
    await deps.wait(UNKNOWN_WAIT_MS);
    ev = await deps.evidence(repoRoot, number);
  }
  if (ev === undefined) return { why: `the merge evidence for PR #${number} could not be read` };
  // Before every ending that leaves the merge to a person: only a PR of this repository is one to merge.
  const source = sourceProblem(ev);
  if ((ev.ok === true || ev.mergeStateStatus === "BLOCKED") && source !== undefined)
    return { why: `PR #${number} is not this run's to merge: ${source}` };
  if (ev.ok !== true && ev.mergeStateStatus === "BLOCKED") {
    const gap = await Promise.resolve(deps.blocked(ctx, number, head)).catch(
      (err: unknown) => (err as Error)?.message ?? String(err),
    );
    return gap === undefined
      ? {
          number,
          ev,
          waits: `every check of PR #${number} passed, and the forge still asks for something before a merge, such as an approval (mergeStateStatus is BLOCKED)`,
        }
      : { why: `the forge says PR #${number} is not mergeable — ${gap}` };
  }
  if (ev.ok !== true)
    return {
      why: `the forge says PR #${number} is not mergeable — ${ev.reason ?? "no reason given"}`,
    };
  if (ev.inconclusive.length > 0)
    return { why: `required checks reporting skipped/neutral: ${ev.inconclusive.join(", ")}` };
  if (ev.failing.length > 0) return { why: `checks failing: ${ev.failing.join(", ")}` };
  const prHead = ev.headOid;
  if (prHead === undefined || !isFullCommitSha(prHead))
    return {
      why: `the forge gave no full head OID to pin the merge to — ${ev.headOidError ?? "no reason given"}`,
    };
  if (prHead !== head)
    return {
      why: `the PR head ${prHead.slice(0, 12)} is not the verified head ${head.slice(0, 12)}`,
    };
  return { number, ev };
}

/** A bounded, single-line reason for the durable close disclosure. */
function closeError(err: unknown): string {
  return oneLine(String((err as Error)?.message ?? err), 300);
}

type IssueCloseField = Pick<Outcome, "issueClose" | "issueCloseReason">;

function issueCloseFailed(reason: string): IssueCloseField {
  return { issueClose: "close-failed", issueCloseReason: reason };
}

/** The issue backstop, outside the merge's refusal path: once MERGED, a failed
 * read or close is disclosure, never a reason to call the completed merge refused. */
async function issueCloseOutcome(
  ctx: HandlerCtx,
  deps: LandDeps,
  prNumber: number,
): Promise<IssueCloseField> {
  let associated: number | undefined;
  try {
    associated = await deps.prAssociationAfter(ctx.repoRoot, prNumber);
  } catch (err) {
    return issueCloseFailed(
      `could not verify the issue association for PR #${String(prNumber)}: ${closeError(err)}`,
    );
  }
  if (associated !== ctx.issue)
    return issueCloseFailed(
      `PR #${String(prNumber)} is not verifiably associated with issue #${String(ctx.issue)}; the issue backstop was skipped`,
    );

  let state: IssueState | undefined;
  try {
    state = await deps.issueState(ctx.repoRoot, ctx.issue);
  } catch (err) {
    return issueCloseFailed(`could not read issue #${String(ctx.issue)}: ${closeError(err)}`);
  }
  if (state === "CLOSED") return { issueClose: "closed-by-keyword" };
  if (state !== "OPEN")
    return issueCloseFailed(
      `issue #${String(ctx.issue)} reported an unreadable state: ${oneLine(String(state), 80)}`,
    );

  let comment: string | undefined;
  if (handoffChannel() !== "host") {
    let mergeCommit: string | undefined;
    try {
      mergeCommit = await deps.mergeCommitAfter(ctx.repoRoot, prNumber);
    } catch (err) {
      return issueCloseFailed(
        `could not read merge commit for PR #${String(prNumber)}: ${closeError(err)}; issue left open for retry`,
      );
    }
    if (mergeCommit === undefined || !isFullCommitSha(mergeCommit))
      return issueCloseFailed(
        `could not read merge commit for PR #${String(prNumber)}: forge reported ${oneLine(String(mergeCommit), 80)}; issue left open for retry`,
      );
    const marker = `<!-- pi-rukas:land-closed issue=${String(ctx.issue)} pr=${String(prNumber)} commit=${mergeCommit} -->`;
    comment = `${marker}\nClosed by lean: PR #${String(prNumber)} merged at merge commit ${mergeCommit}.`;
  }
  try {
    await deps.closeIssue(ctx.repoRoot, ctx.issue, comment);
  } catch (err) {
    return issueCloseFailed(`could not close issue #${String(ctx.issue)}: ${closeError(err)}`);
  }
  return { issueClose: "closed-by-landing" };
}

/** The `land` step. Returns `merged` | `refused`; never throws. */
export async function landOutcome(ctx: HandlerCtx, deps: LandDeps): Promise<Outcome> {
  const refuse = (why: string): Outcome => ({
    kind: "refused",
    reason: `land refused: ${why}`,
  });
  // Only for a refusal that leaves the merge to a person. What the forge refuses, or what nobody could read, is
  // not that, so a host is not told that a merge is all this PR lacks.
  const leave = (why: string): Outcome => ({ ...refuse(why), personMerges: true });
  // The head the direct certificate covers, which is what the merge must be about.
  const head = landableHead(ctx.steps);
  if (head === undefined)
    return refuse(
      leanDirectLandEnabled()
        ? "no verified head on the step log"
        : "direct landing is off (PI_ENSEMBLE_LEAN_DIRECT_LAND)",
    );

  const branch = specifyBranch(ctx.run.branch, ctx.issue);
  const grant = await landGrant(ctx, deps);
  if (!grant.ok) {
    // Left to a person only while the PR is still one to merge: it may have changed since `ci` read it.
    const pr = await verifiedPr(deps, ctx, head).catch((err) => ({
      why: `the PR could not be read — ${(err as Error)?.message ?? String(err)}`,
    }));
    if ("why" in pr) return refuse(`${grant.why}; also, ${pr.why}`);
    const target = await otherTarget(ctx, branch, head, pr.ev, deps);
    return leave([pr.waits, grant.why, target].filter((why) => why !== undefined).join("; "));
  }

  const merged = async (number: number): Promise<Outcome> => {
    const issueClose = await issueCloseOutcome(ctx, deps, number).catch((err: unknown) =>
      issueCloseFailed(`could not close issue #${String(ctx.issue)}: ${closeError(err)}`),
    );
    return {
      kind: "merged",
      reason: `merged PR #${String(number)} at ${head.slice(0, 12)} — ${grant.why}`,
      ...issueClose,
    };
  };

  const unreviewed = landReviewRefusal(ctx.steps, head);
  if (unreviewed !== undefined)
    return heldForReview(deps, ctx.repoRoot, prNumberFromLog(ctx.steps), unreviewed);
  try {
    const pr = await verifiedPr(deps, ctx, head);
    if ("why" in pr) {
      // A previous attempt may have merged before its issue backstop failed. Retry
      // only that backstop when the merged PR still names the verified head.
      if (pr.why === NO_OPEN_PR && deps.mergedPr !== undefined) {
        const mergedPrRead = await deps.mergedPr(ctx.repoRoot, prNumberFromLog(ctx.steps)).then(
          (pr) => ({ ok: true as const, pr }),
          (err: unknown) => ({ ok: false as const, err }),
        );
        if (!mergedPrRead.ok)
          return refuse(`could not read the recorded merged PR — ${closeError(mergedPrRead.err)}`);
        const mergedPr = mergedPrRead.pr;
        if (mergedPr !== undefined) {
          const mergedHead = mergedPr.headRefOid;
          if (mergedHead === head) return merged(mergedPr.number);
          if (mergedHead === undefined || !isFullCommitSha(mergedHead))
            return refuse(
              `the merged PR #${String(mergedPr.number)} gave no full head OID to verify against the verified head`,
            );
          return refuse(
            `the merged PR head ${mergedHead.slice(0, 12)} is not the verified head ${head.slice(0, 12)}`,
          );
        }
      }
      return refuse(pr.why);
    }
    // A grant permits a merge the forge would do, not one it blocks.
    if (pr.waits !== undefined) {
      const target = await otherTarget(ctx, branch, head, pr.ev, deps);
      return leave(target === undefined ? pr.waits : `${pr.waits}; ${target}`);
    }
    const { number, ev } = pr;
    // The merge-author gate, after every check that could refuse and
    // before the one call that cannot be undone. The author comes from the
    // evidence read above (`mergeEvidenceViewCmd` carries `author`), so the login
    // judged belongs to the same PR state the head pin was taken from; the
    // allowlist is read at the run's base sha by the shared gate, never here and
    // never from the working tree.
    const authorGate = await deps.checkAuthor(
      ctx.repoRoot,
      ctx.run.baseSha,
      authorFromRead(evidenceAuthorRead(ev)),
    );
    if (authorGate.ok !== true)
      return leave(`the merge-author gate refused it — ${authorGate.reason ?? "no reason given"}`);
    const held = await landHold(ctx, branch, head, ev, grant.protectedPaths, deps);
    if (held !== undefined) return leave(held);
    // Asked again of the head the forge answered, with nothing left between the answer and the merge.
    const late = landReviewRefusal(ctx.steps, head);
    if (late !== undefined)
      return await heldForReview(deps, ctx.repoRoot, prNumberFromLog(ctx.steps), late);
    let pause: { paused: boolean; why: string };
    try {
      pause = await deps.paused(ctx.repoRoot);
    } catch (err) {
      pause = { paused: true, why: (err as Error)?.message ?? String(err) };
    }
    if (pause.paused) return leave(`merging is paused — ${pause.why}`);
    await deps.merge(ctx.repoRoot, {
      number,
      headOid: head,
      method: "squash",
      subject: deps.mergeSubject?.(ctx.repoRoot, ctx.issue),
    });
    const after = await deps.stateAfter(ctx.repoRoot, number);
    if (after !== "MERGED")
      return refuse(`the PR reports ${String(after)} after the merge, not MERGED`);
    return merged(number);
  } catch (err) {
    return refuse(`the forge refused the pinned merge — ${(err as Error)?.message ?? String(err)}`);
  }
}

/**
 * work-status-park-reason — why a parked cycle parked, read from its state file.
 *
 * The single reader that turns a terminal `WorkState` into the `cap <name>`
 * reason every surface renders, so the advice cannot disagree with the state
 * file. The suffixes it appends (`:build-residue`, `:import-fault`, the
 * host-exhaustion marker) are the carriers the park-advice renderer matched on
 * (`humanActionFor`, deleted with the classic `/work-status` surface).
 */
import { capStep as capToStep } from "./headless/caps.ts";
import { ownerIsGone, selfIdentity } from "./process-liveness.ts";
import { isHostExhaustionFailure } from "./work-driver-exec-error.ts";
import { isVerifyEnvFaultFailure } from "./work-driver-verify-env-fault.ts";
import { deferredLeftoverPath, deferredLeftoverStep } from "./work-status-parks.ts";
import type { WorkState } from "./workflow-state.ts";

/**
 * A live owner is only trusted while its record still answers "alive".
 *
 * #1871 — the verdict is the identity judge's: a record carrying host / pidns /
 * startTime
 * is probed only when both match this process, so a driver in a sibling
 * container that shares this hostname is not called a corpse, and a "foreign"
 * owner counts as ALIVE here (the group stays parked rather than being handed
 * `--restart` advice that would race two drivers on one issue). A record with
 * no identity is a pre-#1871 file and keeps today's pid-only answer.
 */
function ownerAlive(state: WorkState): boolean {
  const owner = state.owner;
  return owner !== undefined && !ownerIsGone(owner, selfIdentity());
}

/** The reason suffix the park-advice renderer matched on for a gate the host could not run. */
export const HOST_EXHAUSTION_SUFFIX = "host-resource-exhaustion";

/** #1421 — the suffix for a gate declined by git-ignored build output. */
export const BUILD_RESIDUE_SUFFIX = "build-residue";

/**
 * #2679 — the suffix for a gate whose command imported nothing. Carried on the
 * reason because the park-advice renderer matched there: without it an environment
 * fault gets the "inspect the diff" advice for a diff that was never judged.
 */
export const VERIFY_ENV_FAULT_SUFFIX = "import-fault";

/**
 * #1101 — queue-raised park reasons, recognised here as well as by
 * `isQueueLevelPark`.
 *
 * These never came from a cycle: the queue raised them about a group it never
 * dispatched. `parkReason` reads a STATE FILE, and for these groups there is
 * none — so the shapes below are not reasons this function produces, they are
 * the reasons it must not mistake for one. A queue-level park writes an entry
 * with no state file behind it, and a renderer or a `/work-status` reader that
 * walks in expecting `cap <cycle-cap>` + a step to inspect will send the
 * operator to a diff that was never written. `isQueueLevelPark` is the single
 * test for that, shared so the two places cannot drift.
 *
 * `cross-group-conflict` is deliberately NOT in this list. It shares its name
 * with the reactive plan-time check in `work-driver-path-claims.ts`, which
 * raises it from inside a cycle that HAD dispatched — so the bare word cannot
 * answer the question the renderer asks, and must not earn the never-dispatched
 * treatment: that cycle has a diff to read. The queue's own route (`waitCapFor`)
 * always writes an `in-flight sibling(s) …` detail and no reactive reason
 * carries that text, which is the provenance `QUEUE_SIDE_CONFLICT` below reads.
 * Keeping the name out of this list is what lets `parkReason`'s state-file
 * guard and the `at <step>` suffix stay correct for the cycle-side sighting.
 */
export const QUEUE_PARK_REASONS = [
  "dependency-parked",
  "dependency-timeout",
  "dependency-cycle",
  // #1101 fix-round — the fourth shape: a group the scheduler had taken into
  // the wait list when a halt released every worker (`sweepStranded`). It was
  // missing, so the stranded group rendered with the running-cycle glyph and a
  // step suffix, exactly like the parks that DO have work to salvage — the one
  // thing this list exists to prevent.
  "queue-stranded",
] as const;

/**
 * The queue's own `cross-group-conflict`, recognised by the detail only the
 * queue writes (`waitCapFor`'s `in-flight sibling(s) …` clause).
 */
const QUEUE_SIDE_CONFLICT = /\bcap cross-group-conflict\b.*in-flight sibling\(s\)/;

/**
 * Was this reason raised by the queue about a group it never dispatched?
 *
 * `cross-group-conflict` is the one name with a cycle-side twin, so it is
 * classified by provenance through `QUEUE_SIDE_CONFLICT` rather than by the
 * bare word: a plan-time collision inside a cycle that ran keeps its step.
 */
export function isQueueLevelPark(reason: string | undefined): boolean {
  if (!reason) return false;
  if (QUEUE_SIDE_CONFLICT.test(reason)) return true;
  return QUEUE_PARK_REASONS.some((cap) => new RegExp(`\\bcap ${cap}\\b`).test(reason));
}

export function parkReason(state: WorkState | undefined): {
  reason: string;
  failedStep?: string;
} {
  if (!state) return { reason: "cycle produced no state file" };
  // #1101 — a group the QUEUE parked has no state file of its own, so this
  // function is never the right reader for it. Guarded rather than assumed:
  // `runGroup` can report `started: false` for a group whose on-disk state
  // belongs to a DIFFERENT cycle, and reporting that cycle's cap as this
  // group's reason is how a live cycle's mid-flight cap got printed as a
  // terminal failure with `--restart` advice that would race it.
  //
  // A `running` status with a live owner is not a park — it is a cycle in
  // flight. Reporting its most recent cap-hit as a terminal reason told the
  // operator a live cycle had failed, and recommended `--restart`.
  if (state.pipelineState.status === "running" && ownerAlive(state)) {
    return { reason: "still running — this is not a terminal state" };
  }
  const cap = [...state.eventLog].reverse().find((e) => e.kind === "cap-hit");
  // `lastCompletedStep` is the last step that SUCCEEDED, so reporting it as
  // the failure point names the wrong step. The halt-cascade stamps the real
  // step into the cap (`step-failed:<step>`); prefer that when present. The
  // #753 deferred-creation park has no `step-failed:` prefix by design (it is
  // a deliberate park, not a dispatch failure), so map its step explicitly —
  // the fallback would name `branch` (the last step that succeeded) instead
  // of the dependent phase of develop where the refusal actually happened.
  const capStep =
    cap?.kind === "cap-hit"
      ? cap.cap.startsWith("step-failed:")
        ? cap.cap.slice("step-failed:".length)
        : cap.cap === "deferred-creation:develop"
          ? deferredLeftoverStep()
          : // #1882 — a cap that names its step without a colon (`lens-fix-reposition`
            // runs before the lens-fix dispatch, the only place that step appends
            // its `step-started`, so `lastCompletedStep`/`currentStep` name
            // `lens-review` or the `handoff` the park itself stamps). The mapping
            // lives in `headless/caps.ts::capStep` — ONE table for cap→step — so
            // this reader cannot drift from it.
            capToStep(cap.cap)
      : undefined;
  const step = capStep ?? state.pipelineState.lastCompletedStep ?? state.pipelineState.currentStep;
  if (cap?.kind === "cap-hit") {
    // Carry the specific reason so the park advice can be specific rather
    // than saying "cap intent-park". #380: the merge hold carries the PR
    // number and whether authority was the blocker.
    let suffix = "";
    if (cap.cap === "intent-park" && state.pipelineState.normalisedSpec?.parkReason) {
      suffix = `:${state.pipelineState.normalisedSpec.parkReason}`;
    } else if (cap.cap === "awaiting-human-merge") {
      const granted = state.pipelineState.mergeHold?.authorityGranted ? "granted" : "no-authority";
      suffix = `:${granted}:pr${state.pipelineState.prNumber ?? 0}`;
      if (state.pipelineState.mergeHold?.evidenceFailureKind === "tooling") suffix += ":tooling";
      // #1533 — the head check's own refusal, machine-readably, so the queue's
      // action can name both SHAs instead of sending the operator to the checks
      // on a PR whose CI is green. Carried as a fixed tag (never the free-text
      // reason, which would put prose in the reason's grammar) plus the two OIDs
      // the renderers read out of the state file.
      if (state.pipelineState.mergeHold?.headCheckReason) suffix += ":head";
      // #2181 — the author gate's own refusal, machine-readably and as a fixed tag
      // (never the free text, which would put a login in the reason's grammar).
      // Without it the queue cannot tell a cycle that parked because its author is
      // not a maintainer from one that parked on a moved head — the two need
      // different advice, and both arrive as `awaiting-human-merge`.
      if (state.pipelineState.mergeHold?.authorGateReason) suffix += ":author";
    } else if (cap.cap === "cross-group-conflict") {
      // #1454 — the claimant's number is the only thing that makes this park
      // actionable: the operator has to check ONE cycle, not the whole
      // claims file. Carried machine-readably from the cap's evidence rather
      // than parsed out of prose at the action site.
      const claimant = cap.evidence?.match(/claimant(\d+)/);
      if (claimant) suffix = `:claimant${claimant[1]}`;
    } else if (cap.cap === "deferred-creation:develop") {
      // #753 — name the leftover on the reason so the queue action can
      // point at the exact path (salvage-before-rerun, never --restart).
      const path = deferredLeftoverPath(state);
      if (path) suffix = `:${path}`;
    } else if (
      cap.cap.startsWith("verify-failed:") &&
      state.pipelineState.verifyEvidence?.failures.some(isHostExhaustionFailure)
    ) {
      // The gate never ran (the host could not fork): carry that on the
      // reason so the queue action points at the host, not at the diff.
      suffix = `:${HOST_EXHAUSTION_SUFFIX}`;
    } else if (
      cap.cap.startsWith("verify-") &&
      // #1421 — same treatment for a gate declined by build output: the
      // reason string is what the park-advice renderer matched on, and without the
      // suffix it gets the "inspect the diff" advice.
      //
      // #1421 fix round — read the gate's STRUCTURED decline, not a substring
      // of the failure strings. The label lives in prose whose path text is
      // not ours (a residue path, a quoted log line), and a park that merely
      // MENTIONED it used to earn the build advice when the gate had in fact
      // judged the code. The boolean is the consolidated gate's own decision.
      state.pipelineState.verifyEvidence?.buildResidueOnly === true
    ) {
      suffix = `:${BUILD_RESIDUE_SUFFIX}`;
    } else if (
      // #2679 — read the label the reporter emitted, not a substring an
      // operator-authored path could carry: only a failure string the gate
      // wrote contains it, and the fault is a run that judged nothing.
      cap.cap.startsWith("verify-") &&
      state.pipelineState.verifyEvidence?.failures.some(isVerifyEnvFaultFailure)
    ) {
      suffix = `:${VERIFY_ENV_FAULT_SUFFIX}`;
    }
    return { reason: `cap ${cap.cap}${suffix}`, failedStep: step };
  }
  return {
    reason: `cycle ended as ${state.pipelineState.status}`,
    failedStep: step,
  };
}

/**
 * work-driver-verify-pr17 — PR17 driver-side outcome verification gate.
 * Extracted from work-driver-verify.ts (AGENTS.md §12 file-size limit).
 *
 * Checks EXECUTED evidence (git status, rev-list, forge prView) rather
 * than trusting an agent's "done" claim. Used by runCommitPr as a
 * post-dispatch safety gate.
 */

import type { CommentEvidence } from "./comment-evidence.ts";
import { execp as lensExecp } from "./exec.ts";
import { aheadOfBase } from "./git-range.ts";
import type { FenceLift } from "./work-develop-scope-fence-seam.ts";
import type { CycleContext, DriverContext } from "./work-driver-context.ts";
import { forgeForCycle } from "./work-driver-forge-ctx.ts";
import type { GateHangPathSink } from "./work-driver-gate-hang.ts";
import { type VerifyExecFn, resolveMainline } from "./work-driver-git.ts";
import type { FenceViolationRecord } from "./work-driver-scope-fence.ts";
import type { BaseHealthReport } from "./work-driver-verify-base-health-channels.ts";
import { mergeBaseHealthReport } from "./work-driver-verify-base-health-channels.ts";
import { verifyCmdFor } from "./work-driver-verify-cmd.ts";
import type { ProvenanceDisclosureSink } from "./work-driver-verify-develop-provenance.ts";
import { verifyDevelopOutcome } from "./work-driver-verify-develop.ts";
import {
  beginVerifyRun,
  finishVerifyRun,
  provenVerifyIdentity,
} from "./work-driver-verify-events.ts";
import type { DevelopGateRecord } from "./work-driver-verify-gate-reuse.ts";
import { armVerifyHeartbeat } from "./work-driver-verify-heartbeat.ts";
import type { VerifyStepOutcomeResult } from "./work-driver-verify-pr17-result.ts";
import { type VerifyCommandRecord, newVerifyRecordSlot } from "./work-driver-verify-record.ts";
import type { SelectedVerifyRecord } from "./work-driver-verify-select-exec.ts";
import { shellExecp } from "./work-driver-verify-shell.ts";
import type { AlreadyVerifiedTree } from "./work-driver-verify-tree.ts";
import type { VerifySelectArgs } from "./workflow-state-events-verify-select.ts";
import type { VerifyRunEventFragment } from "./workflow-state-events-verify.ts";
import type { WorkState } from "./workflow-state.ts";

// #1134 follow-up — the argv form must be honoured: the previous
// `promisify(exec)` dropped `argv`, so the commit count ran a bare `git` in
// production (no verifyExecFn is injected there) and every commit-pr read as
// unverifiable. The argv form keeps exec.ts's executor; the shell form —
// the project's verify and smoke commands — is tree-killing (exec-tree.ts).
// The shell form runs the project's commands through the scrubbing executor.
const execp: VerifyExecFn = (cmd, opts) =>
  opts?.argv ? lensExecp(cmd, opts) : shellExecp(cmd, opts);

/**
 * PR17 — Driver-side outcome verification gate.
 *
 * Every quality gate before this PR was LLM judgment (adversarial + six
 * lenses reading diffs/transcripts); nothing driver-side ever EXECUTED
 * anything until post-PR CI. Agents claim "done" and the driver trusted the
 * claim. The rationale for executing instead is this repo's own record: the
 * silent merges #245 and #253, and the phantom-handoff class — an agent's
 * "done" that no command ever confirmed. That is the class of failure this
 * gate exists against. For context only, the MAST taxonomy (Cemri et al.,
 * arXiv 2503.13657) counts it as a top-level category — Task Verification,
 * 21.3% of annotated failures — and the paper's best orchestration-layer
 * intervention, a high-level objective-verification step, was worth +15.6%
 * task success with completion rates still low. The gate itself does not rest
 * on those figures. It checks executed evidence, costs zero LLM tokens, and
 * shortens the failure loop from post-PR CI churn to pre-commit.
 *
 * Checks by step:
 *
 *   develop — delegated to verifyDevelopOutcome in work-driver-verify-develop.ts.
 *
 *   commit-pr —
 *     (a) commits exist on the branch: `git rev-list --count
 *         origin/<base>..<branchName>` > 0 at repoRoot (#451 — the branch
 *         is named explicitly so the gate works regardless of repo-root checkout).
 *         (#1134: the count is now `--right-only origin/<base>...origin/<branch>`,
 *         the mainline comes from detectMainline, and an unreadable count fails closed.)
 *     (b) the parsed PR number resolves via the forge adapter. When ops
 *         forgot the `pr: <N>` marker, fall back to a head-branch PR
 *         list and ADOPT the number into pipelineState
 *         (bonus repair — pre-PR17 a missing marker degraded handoff
 *         targeting). No PR found at all = the "opened a PR" claim was
 *         hollow.
 *
 * Failure semantics: returns `{ok: false, failures}` — the caller emits
 * cap-hit `verify-failed:<step>` → handoff with evidence in
 * pipelineState.verifyEvidence. Infra errors on OUR side (git itself
 * erroring at repoRoot) are notes, not failures — same no-false-alarm
 * stance as verifyConsolidation. The commit count is the exception (#1134):
 * if git cannot give it, the commit evidence is unverifiable, which is a failure.
 */
/** PR17 — escape hatch: PI_ENSEMBLE_VERIFY=0 disables the outcome gate. */
export function verifyGateEnabled(): boolean {
  const v = process.env.PI_ENSEMBLE_VERIFY;
  return v !== "0" && v !== "false";
}

/**
 * #1765 — the pre-develop base-health probe's opt-out. Two switches, with
 * different reach, and both of them skip the probe:
 *
 *   - `PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=0` suppresses ONLY the pre-develop
 *     probe. The develop gate's post-failure `compareWithBaseline` — the
 *     pre-#1765 behaviour — keeps running, so the operator gets the old cost
 *     model back, not a stricter gate.
 *   - `PI_ENSEMBLE_VERIFY=0` is the gate's own switch and skips the probe too:
 *     one gate, one switch. A probe that parks the cycle while the gate it
 *     belongs to is switched off would be a second gate wearing the first's
 *     name.
 */
export function baseHealthProbeEnabled(): boolean {
  const v = process.env.PI_ENSEMBLE_DEVELOP_BASELINE_PROBE;
  if (v === "0" || v === "false") return false;
  return verifyGateEnabled();
}

/**
 * The command the driver's own gates run — after develop, after every
 * adversarial fix pass, and on the consolidated tree at commit-pr — or
 * undefined when the gate is disabled or the project has no command. The
 * adversarial reviewer is told the driver owns this command so it does not
 * spend a whole gate's wall-clock re-proving a result the driver already has.
 */
export async function driverGateCmd(repoRoot: string): Promise<string | undefined> {
  return verifyGateEnabled() ? verifyCmdFor(repoRoot) : undefined;
}

/** The fields of the forge `prView` result this gate reads. */
export interface PrView {
  state?: string;
  headRefName?: string;
}

/**
 * Is this the PR this cycle opened?
 *
 * Fails CLOSED on anything unreadable. Unlike the review threshold — where
 * silent doctrine is the normal case and the default applies — this guards the
 * one irreversible act in the cycle, so an answer it cannot understand is a
 * refusal rather than a shrug.
 */
export function judgePrIdentity(
  branchName: string | undefined,
  view: PrView | undefined,
): { ok: true } | { ok: false; failure: string } {
  if (!branchName) {
    return {
      ok: false,
      failure: "cannot be bound to this cycle: no branch was recorded",
    };
  }
  if (!view?.headRefName) {
    return {
      ok: false,
      failure: "returned no headRefName, so it cannot be bound to this cycle's branch",
    };
  }
  if (view.headRefName !== branchName) {
    return {
      ok: false,
      failure: `is opened against \`${view.headRefName}\`, not this cycle's branch \`${branchName}\` — the number does not belong to this cycle`,
    };
  }
  if (view.state !== "OPEN") {
    return {
      ok: false,
      failure: `is ${view.state ?? "in an unreported state"}, not OPEN — there is nothing here left to merge`,
    };
  }
  return { ok: true };
}

export async function verifyStepOutcome(
  ctx: CycleContext,
  state: WorkState,
  step: "develop" | "commit-pr",
): Promise<VerifyStepOutcomeResult> {
  const failures: string[] = [];
  const notes: string[] = [];
  if (!verifyGateEnabled()) {
    return {
      ok: true,
      failures,
      notes: ["PI_ENSEMBLE_VERIFY=0 — outcome gate skipped"],
    };
  }
  const execFn = ctx.verifyExecFn ?? execp;

  if (step === "develop") {
    // #782 — the flake callback is wired at this layer: on recovery it
    // returns a success verdict carrying the flag the caller routes.
    let flakeEvidenceTail: string | undefined;
    let consolidatedLogPath: string | undefined;
    const fenceViolations: FenceViolationRecord[] = [];
    const fenceLifts: FenceLift[] = [];
    const commentEvidence: CommentEvidence[] = [];
    let baselineRedOnly = false;
    // #1765 — the probe established a red base for the command the gate ran. A
    // separate flag from the one above, which also demands every failure be the
    // base's: the CAP reads THIS one, so a foreign entry beside a red base parks
    // the cycle instead of spending a corrective round on it.
    let baselineRedEstablished = false;
    // #1240 — the identity that justified skipping the consolidated run.
    // Captured here and returned structurally: the caller appends the event,
    // which is where the event log lives.
    let consolidatedVerifySkipped: AlreadyVerifiedTree | undefined;
    // #1421 fix round — the consolidated gate's structured "declined on
    // nothing but build residue" signal, captured here and returned on the
    // result so the cap router reads a boolean rather than a substring.
    let buildResidueOnly = false;
    // #1427 round 3 — the hang reports of THIS gate call, in a sink created
    // here rather than on the cycle context. The context is the wrong scope:
    // it lives for the whole cycle and `verifyStepOutcome` is called up to
    // three times in one develop step (first pass, fence merge-and-retry,
    // sibling-symbol merge), so a cap emitted by the second or third call
    // carried the FIRST call's report paths in its `logPaths` — the handoff
    // pointed the operator at a file from a run that had nothing to do with the
    // cap, and the fence-retry fallback could name reports for a re-run that
    // killed nothing at all. One sink per call, returned as this call's
    // `hangLogPaths`, is the scope the cap actually has.
    const hangSink: GateHangPathSink = {};
    let gateRecord: DevelopGateRecord | undefined;
    // #1647 — a holder, not a `let` assigned in a callback: the callback fills
    // it and the return below reads it, and a closure-assigned `let` reads as
    // always undefined to the type checker.
    const selectedOut: { record?: SelectedVerifyRecord } = {};
    // #1667 — the verify command gate fills this in place (see VerifyRecordSlot).
    const verifyRecord = newVerifyRecordSlot();
    // #2283 — the provenance disclosures of THIS gate call, in a holder created here for the
    // same scope reason as `hangSink`: `verifyStepOutcome` is called up to three times in one
    // develop step, and a disclosure list that accumulated on the cycle context would put an
    // earlier round's unverifiable tokens in this round's PR body.
    const provenanceSink: ProvenanceDisclosureSink = {};
    // #2450 — the selector's verdict for THIS gate call, in a sink created here for
    // the same per-call scope reason as `provenanceSink`: `verifyStepOutcome` runs
    // up to three times in one develop step, and a verdict that accumulated on the
    // cycle context would report an earlier round's selection against this one.
    const verifySelectSink: { verdict?: VerifySelectArgs } = {};
    // The background base probe's report, once the gate read one (see the
    // `baseHealthProbe` / `baseHealthConsulted` fields below): the develop gate is
    // the only reader, so it is also the only writer. An accumulator rather than
    // two `let`s so the fold below is the ONLY thing that decides what a report
    // overwrites — #1809's bug lived in exactly that decision, made here as two
    // unconditional assignments, which erased whichever half arrived first.
    const baseHealthOut: { report?: BaseHealthReport } = {};
    const verifyStarted = await beginVerifyRun(ctx, state, step);
    // The beat runs for the WHOLE awaited gate — the compiler canary, the
    // gate-reuse reads, the per-worktree, consolidated and baseline legs —
    // because every one of them is a span on which the host's stream otherwise
    // hears nothing. Cleared in the `finally` below: `verifyDevelopOutcome` can
    // throw, and a beat outliving the gate would beat for a run that ended.
    // `verifyHeartbeat` is the injected pump (see DriverContext); production
    // leaves it unset and arms the real one.
    const stopHeartbeat =
      verifyStarted === undefined
        ? () => {}
        : ctx.verifyHeartbeat
          ? ctx.verifyHeartbeat({
              ctx,
              state,
              step,
              command: verifyStarted.command,
              intervalMs: ctx.verifyHeartbeatMs,
              startedAt: verifyStarted.at,
            })
          : armVerifyHeartbeat({
              ctx,
              state,
              started: verifyStarted,
              startedAt: verifyStarted.at,
              intervalMs: ctx.verifyHeartbeatMs,
            });
    try {
      await verifyDevelopOutcome(ctx, state, execFn, failures, notes, {
        // #782 — the flake callback is wired at this layer: on recovery it
        // returns a success verdict carrying the flag the caller routes.
        onVerifyFlakeRecovered: (evidenceTail) => {
          flakeEvidenceTail = evidenceTail;
        },
        fenceViolations,
        fenceLifts,
        // #1557 — the spec the develop scope gate reads PATTERN slots from, so a
        // file the spec authorised (and the plan schema forbids declaring) counts
        // as declared. Driver state only: the fence never reads issue prose.
        spec: state.pipelineState.normalisedSpec,
        onConsolidatedLogPath: (logPath) => {
          consolidatedLogPath = logPath;
        },
        commentEvidence,
        onBaselineRedOnly: () => {
          baselineRedOnly = true;
        },
        // #1765 — the cap claim, weaker than the excuse claim above: an
        // established red base, whatever the excuse question answered.
        onBaselineRedEstablished: () => {
          baselineRedEstablished = true;
        },
        // #1240 review r2 — without this callback the identity the probe
        // recorded is DROPPED: `verifyDevelopOutcome` threads the out-parameter
        // to the report layer, which calls it, and `consolidatedVerifySkipped`
        // would stay undefined so no caller appended the event. The note still
        // appeared, which is exactly how the gap hid: the note is rendered from
        // `cons.skipped` independently of the callback.
        onConsolidatedVerifySkipped: (skipped) => {
          consolidatedVerifySkipped = skipped;
        },
        // #1421 fix round — the consolidated gate's structured "declined on
        // nothing but build residue" signal, captured here and returned on the
        // result so the cap router reads a boolean rather than a substring.
        onBuildResidueOnly: () => {
          buildResidueOnly = true;
        },
        // #1427 fix round — the walker is a test seam for the hang reports, and
        // it has to reach BOTH legs of the gate (per-worktree and consolidated).
        ...(ctx.walkProcessTree !== undefined ? { walkProcessTree: ctx.walkProcessTree } : {}),
        // #1427 round 3 — this call's sink, threaded to every writer below.
        hangSink,
        verifyRecord,
        provenanceDisclosures: provenanceSink,
        // #1415 — captured and returned: the caller owns the state it lands on.
        onGateRecorded: (pass, greens, refuted) => {
          gateRecord = { pass, greens: [...greens], refuted: [...refuted] };
        },
        onSelectedVerify: (record) => {
          selectedOut.record = record;
        },
        verifySelectSink,
        onBaseHealth: (report) => {
          baseHealthOut.report = mergeBaseHealthReport(baseHealthOut.report ?? {}, report);
        },
      });
    } finally {
      stopHeartbeat();
    }
    const flakeRecovered = flakeEvidenceTail !== undefined;
    // #3027 — the identity binds to what the probe proved (see
    // `provenVerifyIdentity`), never the root's checkout HEAD.
    const verifyEvents = finishVerifyRun(
      verifyStarted,
      failures.length === 0,
      await provenVerifyIdentity(ctx, consolidatedVerifySkipped),
    );
    return {
      ok: failures.length === 0,
      failures,
      notes,
      ...(fenceViolations.length > 0 ? { fenceViolations } : {}),
      ...(fenceLifts.length > 0 ? { fenceLifts } : {}),
      ...(flakeRecovered ? { flakeRecovered: true } : {}),
      ...(consolidatedLogPath !== undefined ? { logPath: consolidatedLogPath } : {}),
      ...(baselineRedOnly ? { baselineRedOnly: true } : {}),
      ...(baselineRedEstablished ? { baselineRedEstablished: true } : {}),
      ...(consolidatedVerifySkipped !== undefined ? { consolidatedVerifySkipped } : {}),
      ...(verifyEvents.length > 0 ? { verifyEvents } : {}),
      ...(buildResidueOnly ? { buildResidueOnly: true } : {}),
      ...(gateRecord !== undefined ? { gateRecord } : {}),
      // The background base probe's report, when this gate read one: the caller
      // records it into state through `recordDevelopGateEvents`. Each half is
      // carried only when the report actually carried it — the same fold every
      // other layer applies, now applied here too.
      ...(baseHealthOut.report?.collected !== undefined
        ? { baseHealthProbe: baseHealthOut.report.collected }
        : {}),
      ...(baseHealthOut.report?.consulted !== undefined
        ? { baseHealthConsulted: baseHealthOut.report.consulted }
        : {}),
      ...(selectedOut.record !== undefined ? { selectedVerify: selectedOut.record } : {}),
      // #2450 — the selector's verdict for THIS gate call, read from the sink the
      // chain filled: a verdict the plan computed and nobody carried is how the
      // selector stayed invisible while it was inert.
      ...(verifySelectSink.verdict !== undefined ? { verifySelect: verifySelectSink.verdict } : {}),
      verifyRun: verifyRecord.current,
      // #2283 — only when this run filled it: a run that never executed the gate has nothing
      // to disclose, and an empty array here would render an empty section header.
      ...(provenanceSink.disclosures !== undefined && provenanceSink.disclosures.length > 0
        ? { provenanceDisclosures: [...provenanceSink.disclosures] }
        : {}),
      // #1427 round 3 — read the sink THIS call created, not the cycle context:
      // the list is exactly the reports this gate run wrote, which is what the
      // cap emit site needs. (It used to read `ctx.gateHangLogPaths`, which
      // accumulated across every gate call of the cycle, so a late cap named
      // early runs' reports.)
      ...(hangSink.gateHangLogPaths !== undefined && hangSink.gateHangLogPaths.length > 0
        ? { hangLogPaths: [...hangSink.gateHangLogPaths] }
        : {}),
      commentEvidence,
    };
  }

  // step === "commit-pr"
  // #1134 — the same mainline resolution readIntegratedDiff uses (detectMainline).
  // Unresolved has no base to count against, so it fails closed below.
  const mainline = await resolveMainline(ctx.repoRoot, execFn);
  const base = mainline.ok ? mainline.branch : undefined;
  // #451 — name the integration branch explicitly. `origin/<branchName>`
  // requires the branch to be pushed, which it is at commit-pr time (ops
  // pushes before opening the PR). Using the local ref name (not
  // `origin/<branch>`) because the commit-pr gate can run before push in
  // some edge cases; the local ref is what the cycle created.
  // #1134 supersedes the local-ref choice above: the head is origin/<branch>.
  // #1134 — head is origin/<branch>, the ref readIntegratedDiff reads. This gate
  // runs after integrate() has pushed (work-driver-commit-pr-events.ts), so the
  // remote-tracking ref exists. Three-dot + --right-only: the branch's own
  // commits, measured from the merge base.
  const branch = state.pipelineState.branchName;
  if (base === undefined) {
    const reason = mainline.ok ? "unknown" : mainline.reason;
    failures.push(
      `could not count commits: the mainline is unresolved (${reason}) — commit evidence is unverifiable`,
    );
  } else if (!branch) {
    failures.push(
      `could not count commits ahead of origin/${base}: no branch name was recorded for this cycle`,
    );
  } else {
    const ahead = await aheadOfBase(execFn, ctx.repoRoot, `origin/${base}`, `origin/${branch}`);
    switch (ahead.kind) {
      case "ahead":
        break;
      case "empty":
        // #1332 — state what was measured; the ops reply may have said
        // nothing was committed, so the text never attributes a claim to it.
        failures.push(
          `the branch has zero commits ahead of origin/${base} after commit-pr — nothing was committed`,
        );
        break;
      case "unpushed":
        // The count reads origin/<branch>; a clone that never pushed it has nothing
        // to count, and that is a named fact, not an unverifiable reading.
        failures.push(
          `origin/${branch} not found in this clone — the branch was not pushed from here`,
        );
        break;
      case "unresolved":
      case "unknown": {
        // Unreadable or unresolvable is unknown, never zero and never a pass.
        const why = ahead.kind === "unknown" ? ahead.error : ahead.reason;
        failures.push(`${why} — commit evidence is unverifiable`);
        break;
      }
    }
  }
  let adoptedPrNumber: number | undefined;
  let prToCheck = state.pipelineState.prNumber;
  if (prToCheck === undefined) {
    // Ops forgot the `pr: <N>` marker. Try to resolve by branch name
    // before declaring failure (bonus repair for handoff targeting).
    const branch = state.pipelineState.branchName;
    if (branch) {
      const forge = await forgeForCycle(ctx, execFn);
      if (forge) {
        try {
          const prs = await forge.prList({ sourceBranch: branch });
          const n = prs[0]?.number;
          if (n !== undefined && Number.isFinite(n) && n > 0) {
            adoptedPrNumber = n;
            prToCheck = n;
            notes.push(
              `ops omitted the pr: marker; resolved PR #${n} via forge prList by head branch`,
            );
          }
        } catch {
          // forge unavailable or no PR — the check below reports it.
        }
      }
    }
    if (prToCheck === undefined) {
      failures.push(
        "no PR exists for the branch: the commit-pr reply carried no `pr: <N>` marker and the forge lists none for the head branch — the step is not backed by an actual PR",
      );
    }
  }
  if (prToCheck !== undefined) {
    // The number may have come from an ops child's reply. Asking whether it
    // resolves proves only that SOME PR has that number — in a busy repo the
    // numbers around a real PR are all live PRs, so a plausible mistake is a
    // valid one. Bind it to the branch instead: that is driver-computed, and
    // `gh pr create --head` opened the PR against exactly it.
    let view: PrView | undefined;
    const forge = await forgeForCycle(ctx, execFn);
    if (forge) {
      try {
        const pr = await forge.prView(prToCheck);
        view = { state: pr.state, headRefName: pr.headRefName };
      } catch (err) {
        const e = err as Error & { stderr?: string };
        failures.push(
          `PR #${prToCheck} does not resolve via the forge adapter: ${(e.stderr ?? e.message ?? "").slice(0, 200)}`,
        );
      }
    } else {
      failures.push(`PR #${prToCheck} cannot be verified: forge undetermined for this repo`);
    }
    if (view !== undefined) {
      const identity = judgePrIdentity(state.pipelineState.branchName, view);
      if (!identity.ok && identity.failure) {
        failures.push(`PR #${prToCheck} ${identity.failure}`);
      }
    }
  }
  return { ok: failures.length === 0, failures, notes, adoptedPrNumber };
}

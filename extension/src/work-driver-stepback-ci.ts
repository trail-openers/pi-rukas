/**
 * work-driver-stepback-ci — Step 7h (step-back) + Step 8 (CI monitoring)
 * handlers.
 *
 * Extracted from work-driver.ts (issue #171 file-size hygiene). Grouped
 * together as small tail-pipeline steps — step-back reroutes to handoff
 * with a spec-revision proposal; CI is the last gate before merge.
 *
 * Issue #279 adds the verify-full tier to runCi BEFORE the ops CI-poll dispatch
 * dispatch.
 */

import type { ExecTreeOpts } from "./exec-tree.ts";
import { readMarker } from "./reply-markers.ts";
import { trace } from "./trace.ts";
import { discloseInPrBody, runCiVerifyFull } from "./work-driver-ci-verify.ts";
import { type CycleContext, type DriverContext, MAX_CI_RETRIES } from "./work-driver-context.ts";
import { forgeTypeForCycle } from "./work-driver-forge-type.ts";
import {
  contradictsSuccess,
  gatherMergeEvidence,
  mergeAuthorityEnabled,
} from "./work-driver-merge-authority.ts";
import { runSingleDispatch } from "./work-driver-merged.ts";
import { inlineCiPrompt, inlineStepBackPrompt } from "./work-driver-prompts-late.ts";
import { isToolchainUnsoundFailure } from "./work-driver-toolchain-canary.ts";
import { foldVerifyAttribution } from "./work-driver-verify-events.ts";
import { verifyCmdFullFor } from "./work-driver-verify-full.ts";
import { keepEvidenceHead } from "./work-driver-verify-full.ts";
import { shellExecp } from "./work-driver-verify-shell.ts";
import { scratchDir } from "./work-driver-workspace.ts";
import { type WorkState, appendEvent } from "./workflow-state.ts";

// Tree-killing: the ci step runs `.pi/verify-cmd-full`, the longest gate. The
// shell executor scrubs driver knobs from its env.
const execp = (cmd: string, opts?: ExecTreeOpts) => shellExecp(cmd, opts);

/**
 * Step-back when findings cluster around a theme. Dispatches @explore with
 * the SDD-six-element step-back prompt.
 *
 * v1: the driver does NOT cluster findings itself (that's fuzzy judgement).
 * It dispatches step-back unconditionally when the cap-hit nextStep routes
 * here, includes the prior lens-findings as input, and lets @explore
 * decide which SDD element is underspecified.
 */
/**
 * PR12 — Parse the @explore step-back reply for the structured fields
 * `sddElement:`, `diagnosis:`, `proposedRevision:`. Lenient: tolerates
 * markdown emphasis around the keys, leading whitespace, multi-line
 * values (everything from the colon to the next `^<key>:` line or the
 * end of the reply). All three fields fall back to empty strings when
 * absent — the renderer surfaces what's present and the cap-hit fires
 * regardless so the handoff still happens.
 */
export function parseStepBackReply(text: string): {
  sddElement: string;
  diagnosis: string;
  proposedRevision: string;
} {
  const extract = (key: string): string => {
    // Anchor key at start-of-line (input start OR after newline). Capture
    // is non-greedy + multi-line ([\s\S]*?) and terminates at the next
    // recognised key OR end-of-input. `$` without `m` flag matches end-
    // of-input only — `m` would terminate at the first newline and lose
    // multi-line values like proposedRevision.
    const re = new RegExp(
      String.raw`(?:^|\n)\s*[*_\x60]*${key}[*_\x60]*\s*:\s*([\s\S]*?)(?=\n\s*[*_\x60]*(?:sddElement|diagnosis|proposedRevision|alternativeApproach)[*_\x60]*\s*:|$)`,
      "i",
    );
    const m = text.match(re);
    return (m?.[1] ?? "").trim();
  };
  return {
    sddElement: extract("sddElement"),
    diagnosis: extract("diagnosis"),
    proposedRevision: extract("proposedRevision"),
  };
}

export async function runStepBack(
  ctx: CycleContext,
  state: WorkState,
  now: number,
): Promise<WorkState> {
  const allFindings = state.eventLog
    .filter(
      (e): e is Extract<(typeof state.eventLog)[number], { kind: "lens-issues-found" }> =>
        e.kind === "lens-issues-found",
    )
    .map((e) => e.findings)
    .join("\n---\n");
  let next = await runSingleDispatch(
    ctx,
    state,
    "step-back",
    "explore",
    "explore:step-back",
    now,
    () => inlineStepBackPrompt(ctx.issue, allFindings, scratchDir(ctx.repoRoot, ctx.issue)),
  );
  // PR12 — parse the structured reply + emit step-back-completed and
  // cap-hit so the handoff renderer can branch on cap='step-back-revise-spec'.
  // Pre-PR12 the routing fell through the generic linear table
  // (step-back → handoff) and the handoff renderer had no cap to switch
  // on, surfacing the wrong recovery commands ("git push what's there"
  // etc.) for a spec-revision workflow.
  const last = next.eventLog[next.eventLog.length - 1];
  if (last?.kind === "dispatch-completed") {
    const parsed = parseStepBackReply(last.summary ?? "");
    next = appendEvent(
      next,
      {
        kind: "step-back-completed",
        at: Date.now(),
        jobId: last.jobId,
        sddElement: parsed.sddElement || "(not specified)",
        diagnosis: parsed.diagnosis || "(not specified)",
        proposedRevision: parsed.proposedRevision || "(not specified)",
      },
      {
        kind: "cap-hit",
        at: Date.now(),
        cap: "step-back-revise-spec",
        reviewRound: next.pipelineState.reviewRound,
        nextStep: "handoff",
      },
    );
  }
  return next;
}

/**
 * Step 8 — CI monitoring. ops waits with the bounded `sleep 60` + read poll that
 * `inlineCiPrompt` prescribes (#2333) and reports the outcome. The driver parses
 * the result text for "ci-status: success/failure" so routing is deterministic.
 */
/**
 * PR15 — resolve the ci-step ops timeout. The wait is a poll that runs until CI
 * reaches a terminal status or the cap fires, and real project CI runs regularly
 * exceed the ops role's 10-min default (spawn.ts:141), so the ci-specific override
 * lifts the cap to 30 min by default, env-tunable via
 * `PI_ENSEMBLE_CI_WATCH_TIMEOUT_MS`. It is the same 30 minutes the brief tells the
 * child to poll for, which is why one knob bounds both. Empirical: 3× ops-CI-poll
 * timeouts this session before PR15 forced cycles to false-halt on
 * `step-failed:ci`.
 */
function ciWatchTimeoutMs(): number {
  const envRaw = process.env.PI_ENSEMBLE_CI_WATCH_TIMEOUT_MS;
  const env = Number(envRaw);
  if (Number.isFinite(env) && env > 0) return env;
  return 30 * 60_000; // 30 min default
}

/**
 * #279 — verify-full tier timeout. The full suite can take longer
 * than the fast verify command (e.g., running workspace-wide tests).
 * Default 30 min, env-tunable via `PI_ENSEMBLE_VERIFY_FULL_TIMEOUT_MS`.
 */
function verifyFullTimeoutMs(): number {
  const envRaw = process.env.PI_ENSEMBLE_VERIFY_FULL_TIMEOUT_MS;
  const env = Number(envRaw);
  if (Number.isFinite(env) && env > 0) return env;
  return 30 * 60_000; // 30 min default
}

/**
 * #279 — escape hatch for the verify-full tier. When set to "0" or "false",
 * skips the verify-full command entirely (restores pre-#279 behaviour).
 */
function verifyFullEnabled(): boolean {
  const v = process.env.PI_ENSEMBLE_VERIFY_FULL;
  return v !== "0" && v !== "false";
}

export async function runCi(ctx: CycleContext, state: WorkState, now: number): Promise<WorkState> {
  let next = state;

  // #279 — verify-full tier: read `.pi/verify-cmd-full` and execute it
  // BEFORE the ops CI-poll dispatch. Run in the group's primary
  // worktree, NOT repoRoot (addendum: parallel groups may have repoRoot
  // on a different branch by ci time).
  if (verifyFullEnabled()) {
    const ps = next.pipelineState;

    // Resolve the primary worktree (first key in worktrees map, or repoRoot fallback)
    const primaryWorktreeEntry = Object.entries(ps.worktrees ?? {})[0];
    const primaryWorktree = primaryWorktreeEntry?.[1] ?? ctx.repoRoot;
    const primaryWorktreeId = primaryWorktreeEntry?.[0] ?? "default";

    const cmd = await verifyCmdFullFor(ctx.repoRoot);
    if (cmd) {
      trace(
        `work-driver: ci step — running verify-full in worktree ${primaryWorktreeId}: ${cmd.slice(0, 100)}`,
      );
      // #1647 — the tier's full suite is attributed (flaky / baseline-red do not
      // block). The cycle's whole record goes into the PR body before a passing
      // tier can stand: a disclosure that fails fails the tier.
      const run = await runCiVerifyFull(
        ctx,
        next,
        primaryWorktree,
        cmd,
        verifyFullTimeoutMs(),
        ctx.verifyExecFn ?? execp,
      );
      // Folded on failure too: a failing tier's flaky and baseline-red names are
      // what the handoff and the next commit-pr must still show.
      next = foldVerifyAttribution(next, run.record);
      const written =
        run.outcome === "success" && next.pipelineState.verifyAttribution !== undefined
          ? await discloseInPrBody(ctx, next, execp)
          : { ok: true as const };
      const result =
        written.ok === true
          ? run
          : {
              ...run,
              outcome: "failure" as const,
              output: `${run.output}\n[verify-full] the flaky and baseline-red tests could not be written to the PR body (${written.reason}), so the tier fails`,
            };
      // #782 — a recovered re-run (first failed, second passed) surfaces as
      // status:success with recovered:true, so the handoff can distinguish it
      // from a normal success. The first run's tail is preserved on the event
      // so the operator can see what the flake looked like. On a genuine
      // failure the evidence is the first run's output (what was actually
      // broken); the re-run's output is only recorded if it differs, in which
      // case it is the more recent view of the same defect.
      next = appendEvent(next, {
        kind: "verify-full-status",
        at: Date.now(),
        status: result.outcome,
        ms: result.ms,
        recovered: result.recovered,
        // #782 — for a recovered run, evidenceTail carries the FIRST run's
        // failing tail (what the flake looked like); the re-run passed so its
        // output has no diagnostic value. For a genuine failure, carry the
        // most recent tail (the re-run's, if we ran one).
        //
        // #1762 round 2 (C2) — the cut keeps the ANCHORED head. The producer
        // already chose where the failure sits and says so with `anchorOffset`: an
        // excerpt whose failure opens it must be cut from there, because a blind
        // `slice(-500)` of a 4 KB excerpt that starts at the failure keeps the 500
        // characters of PASSING output that follow it and throws the failure away —
        // #1762's symptom re-created by the reader after the producer fixed it. An
        // excerpt with no anchor at all is a positional tail, and its last words are
        // its tail.
        // #1762 round 3 — the offset is the PRODUCER'S, not a guess about the shape
        // the excerpt happens to be in.
        // #1762 round 4 — and each excerpt carries its OWN offset. `firstRunOutput`
        // is a different string than `output` (for a recovered run it is the first,
        // failing run's stored excerpt, stored by the same `storeTierOutput`), so
        // borrowing `output`'s offset cut the recovered excerpt at a position that
        // describes the other run: when the failure sat in the last excerpt-width of
        // the stream, the window started before it and the head cut from 0 dropped
        // the failure line again. So the recovered branch cuts with the FIRST run's
        // own offset, or none at all when that excerpt has no anchor.
        evidenceTail: keepEvidenceHead(
          result.outcome === "success" && result.recovered
            ? (result.firstRunOutput ?? result.output)
            : result.output,
          result.outcome === "success" && result.recovered
            ? result.firstRunAnchorOffset
            : result.anchorOffset,
        ),
      });

      if (result.outcome === "failure") {
        // #1879 — the compiler canary proved the tier judged nothing. That is
        // not a CI failure: it is the one case develop cannot repair, because
        // the toolchain that would judge the repair is the broken thing. Raise
        // the cap HERE rather than leaving the routing to `nextStep` — the
        // event log must not grow a cap-insensitive tail — and mirror what
        // every other ci cap does by recording the `ci-status: failure` audit
        // event alongside it (see the ci-retry block below).
        if (isToolchainUnsoundFailure(result.output)) {
          trace(
            "work-driver: ci step — verify-full failed on the compiler canary, parking toolchain-unsound",
          );
          // The order is the ci step's own, from the ci-retry block below: the
          // audit event first and the cap-hit LAST, because `nextStep()` routes
          // on the TAIL and the cap is the routing signal. A cap-hit that is
          // not the tail is a park that never happens.
          return appendEvent(
            next,
            {
              kind: "ci-status",
              at: Date.now(),
              status: "failure",
            },
            {
              kind: "cap-hit",
              at: Date.now(),
              cap: "toolchain-unsound",
              reviewRound: next.pipelineState.reviewRound,
              nextStep: "handoff",
              evidence: result.output,
            },
          );
        }
        // Verify-full failed — bump ciRetryCount and skip ops dispatch for
        // this round. The ci-retry cap fires on the round that REACHES the cap,
        // because `routeCiTier` parks at `ciRetryCount >= maxCiRetries`: a
        // stricter comparison here parks the cycle through the router with no
        // `cap-hit` recorded, and the handoff has no gate to name.
        const nextCount = (next.pipelineState.ciRetryCount ?? 0) + 1;
        next = {
          ...next,
          pipelineState: { ...next.pipelineState, ciRetryCount: nextCount },
        };
        if (nextCount >= MAX_CI_RETRIES) {
          // The order is the ci step's own (see the ci-retry block below and the
          // toolchain-unsound park): the audit event FIRST and the cap-hit LAST,
          // because `nextStep()` routes on the TAIL and the cap is the routing
          // signal. A cap-hit that is not the tail is a park that only happens
          // to work because the router's own comparison agrees.
          next = appendEvent(
            next,
            {
              kind: "ci-status",
              at: Date.now(),
              status: "failure",
            },
            {
              kind: "cap-hit",
              at: Date.now(),
              cap: "ci-retry",
              reviewRound: next.pipelineState.reviewRound,
              nextStep: "handoff",
            },
          );
        }
        return next; // Skip ops dispatch on verify-full failure
      }
    } else {
      trace("work-driver: ci step — .pi/verify-cmd-full absent, skipping verify-full tier");
      next = appendEvent(next, {
        kind: "verify-full-status",
        at: Date.now(),
        status: "skipped",
      });
    }
  }

  next = await runSingleDispatch(
    ctx,
    next,
    "ci",
    "ops",
    "ops:ci",
    now,
    () =>
      inlineCiPrompt(ctx.issue, next.pipelineState.branchName, scratchDir(ctx.repoRoot, ctx.issue)),
    { timeoutMs: ciWatchTimeoutMs() },
  );
  // Parse the just-appended dispatch-completed event for a structured status
  // line. The ops prompt asks the agent to end with `ci-status: success` or
  // `ci-status: failure`. If parsing fails (no marker line), we treat as
  // "failure" rather than "pending" — that way the ci-retry cap engages
  // when the ops agent didn't follow the protocol (the empirical failure
  // mode on issue #553 was the ops agent reporting "no PR exists" without
  // emitting the marker, leaving status="pending" → driver stayed at ci
  // → safety-break would eventually fire).
  const last = next.eventLog[next.eventLog.length - 1];
  if (last?.kind === "dispatch-completed") {
    const text = last.summary ?? "";
    // #408 — this was a bare `text.includes("ci-status: success")`: case
    // sensitive, and blind to the `**ci-status:** success` an ops agent
    // routinely writes. Any such drift read as a CI failure, which burnt a
    // retry on a green run and could park a finished cycle. `readMarker`
    // accepts the shapes agents actually emit, and — unlike `includes` —
    // reports ABSENCE distinctly, so the two cases can be told apart in the
    // event payload instead of being collapsed into one.
    const marker = readMarker(text, "ci-status", /(success|failure|pending)/);
    let status: "success" | "failure" | "pending" =
      marker === "success"
        ? "success"
        : marker === "pending"
          ? "pending"
          : // Explicit failure, or no marker at all — treat as failure so the
            // retry cap fires rather than the driver idling at `ci` forever
            // (#553's shape: ops reported "no PR exists" with no marker).
            "failure";
    // Set when executed evidence demoted a claimed success, below: the
    // driver's own sentence, carried onto the cap so the park says why.
    let demotedBy: string | undefined;
    // #380 — a narrated success is a claim, not evidence. The driver used to
    // route to `merged` on `text.includes("ci-status: success")` without ever
    // calling `gh`. Check it: narration cannot PROMOTE a status, but executed
    // evidence can DEMOTE one. (Unreadable `gh` leaves the claim standing —
    // the merge gate fails closed, so being lenient here costs nothing.)
    if (status === "success" && mergeAuthorityEnabled() && next.pipelineState.prNumber) {
      const evidence = await gatherMergeEvidence(
        ctx.verifyExecFn ?? execp,
        ctx.repoRoot,
        next.pipelineState.prNumber,
        // Named by the caller rather than left to the gatherer's last-resort
        // detection (#2226): a demotion decided here must be a CI verdict, and
        // a forge the caller could not resolve is its own refusal.
        await forgeTypeForCycle(ctx, ctx.verifyExecFn ?? execp),
      );
      const contradiction = contradictsSuccess(evidence);
      if (contradiction) {
        trace(`work-driver: ci — ops claimed success, gh disagrees (${contradiction})`);
        // Record WHAT THE DRIVER'S OWN READ SAID, on the park it produces.
        // Without it a demoted run is indistinguishable in the handoff from a
        // CI that was red: the cap's cause sentence is the table's generic
        // "CI failed on every retry" either way, and the operator cannot tell
        // a red board from a green one the gate refused for another reason.
        // Bounded here because the reason joins every name the forge listed.
        demotedBy = (evidence.reason ?? contradiction).replace(/[\r\n]+/g, " ").slice(0, 300);
        status = "failure";
      }
    }
    // Bump ciRetryCount BEFORE appending the event so nextStep's
    // `ciRetryCount >= MAX_CI_RETRIES` check reflects this attempt.
    // Note: verify-full failures already bumped ciRetryCount above; don't
    // bump again to avoid double-counting a single ci-round failure.
    const hasVerifyFullFailure = next.eventLog.some(
      (e) => e.kind === "verify-full-status" && e.status === "failure",
    );
    const nextCount =
      (next.pipelineState.ciRetryCount ?? 0) +
      (status === "failure" && !hasVerifyFullFailure ? 1 : 0);
    next = {
      ...next,
      pipelineState: { ...next.pipelineState, ciRetryCount: nextCount },
    };
    if (status === "failure" && nextCount >= MAX_CI_RETRIES) {
      // Cap hit — emit cap-hit AND ci-status (the cap-hit is the routing
      // signal; ci-status is the audit trail). Driver loop reads the
      // cap-hit branch in nextStep and routes to handoff.
      //
      // The comparison is `>=`, not `>`: `routeCiTier` parks at
      // `ciRetryCount >= maxCiRetries`, so the round the router parks on is the
      // round that REACHES the cap. Raising the cap one round later left that
      // round with a bare `ci-status: failure` tail — the router handed off
      // anyway and the handoff reported "the cycle stopped without recording
      // the gate that stopped it".
      next = appendEvent(
        next,
        { kind: "ci-status", at: Date.now(), status },
        {
          kind: "cap-hit",
          at: Date.now(),
          cap: "ci-retry",
          reviewRound: next.pipelineState.reviewRound,
          nextStep: "handoff",
          ...(demotedBy === undefined ? {} : { evidence: demotedBy }),
        },
      );
    } else {
      next = appendEvent(next, { kind: "ci-status", at: Date.now(), status });
    }
  }
  return next;
}

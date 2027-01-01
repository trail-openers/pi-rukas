/**
 * work-driver-context — shared driver state/type foundation.
 *
 * Extracted from work-driver.ts (issue #171 file-size hygiene). Every
 * step-handler file imports `DriverContext` from here; this file has no
 * dependency on any step-handler file, keeping it a clean leaf that the
 * rest of the driver module graph can sit on top of.
 *
 * Contains: the step display-ordinal table, the per-step failure policy,
 * the review/CI caps `nextStep()` enforces, the `DriverContext` shape
 * every step handler is dispatched with, and the `nextStep()` transition
 * table itself.
 */

import type { DispatchHost } from "./async-jobs-lifecycle.ts";
import type { LensReviewSummary } from "./lens-review.ts";
import type { OnSlowCallback } from "./slow-notice.ts";
import type { DispatchResult, DispatchSpec, WriteFenceOpt } from "./types.ts";
import type { DriverPublishContextFields } from "./work-driver-context-publish.ts";
import type {
  VerifyHeartbeatMs,
  VerifyHeartbeatPump,
} from "./work-driver-context-verify-heartbeat.ts";
import type { ExploreReaskFn } from "./work-driver-explore-reask.ts";
import type { VerifyExecFn } from "./work-driver-git.ts";
import type { DriverHost } from "./work-driver-host.ts";
import type { EmitSink } from "./work-state-emit.ts";
import type { WorkState } from "./workflow-state.ts";

/**
 * Maximum review-fix rounds before the driver halts and routes to the
 * cap-hit handoff path. Two rounds is the whole budget: the first is the full
 * review, the second is the scoped re-review that answers one fix wave. A
 * second fix wave would be a third round, so it does not exist — past the
 * re-review the fix loop has demonstrably stopped converging and a human
 * should look.
 */
export const MAX_REVIEW_ROUNDS = 2;

/**
 * Headless S4 (#1024) — the context a cycle runs with once `enterCycle` has
 * created its emit sink. `persistCycle` takes this shape (or a narrower Pick
 * of it), so a step that writes state cannot be compiled without a sink.
 */
export type CycleContext = DriverContext & { emitSink: EmitSink };

/**
 * #1414 — the shell-executor shape the driver's test seams accept, written once
 * so `verifyExecFn` and `checkpointExecFn` cannot drift. It is an ALIAS of
 * `VerifyExecFn` (the leaf's one executor type), not a second structural copy:
 * an added option there must not silently drop here — the #1279 class. Type-only,
 * so the leaf-ness `work-driver-git.ts` claims is unaffected.
 */
export type DriverExecFn = VerifyExecFn;

export interface DriverContext extends DriverPublishContextFields {
  /** The host the cycle runs in (#1020). Pi-session or a recording test host. */
  host: DriverHost;
  /** Project root (NOT a worktree). State file lives here. */
  repoRoot: string;
  /**
   * S4a (#1162) — this cycle's emit sink, passed to every `writeState`. Absent
   * for a direct step call, in which case persists write without emitting.
   */
  emitSink?: EmitSink;
  /**
   * Headless S4 (#1024) — aborted by the runner's SIGTERM / SIGINT handler (or
   * its `--timeout`). The driver checks it at each step boundary and records
   * the interrupt itself; `signal.reason` is the
   * `interrupted` event's reason (`signal` or `timeout`).
   */
  signal?: AbortSignal;
  /**
   * Headless S4 (#1024) — true only for the headless runner: each child then
   * leads its own process group, so an interrupt reaches its grandchildren.
   * Interactive /work leaves it unset (Ctrl-C reaches the children as before).
   */
  processGroup?: boolean;
  /** Primary issue number — anchors state file path + branch name. For
   * multi-issue cycles this is `issues[0]`. */
  issue: number;
  /** PR10 — full list of issue numbers passed to /work. Optional for
   * back-compat; absent means single-issue (driver treats as [issue]). */
  issues?: number[];
  /**
   * Optional injection point for tests: replace dispatchCore with a fake.
   * Production callers omit this — the default is the real dispatchCore.
   */
  dispatchFn?: (
    host: DispatchHost,
    spec: DispatchSpec,
    opts?: WriteFenceOpt & {
      label?: string;
      skipDeck?: boolean;
      deck?: { cycleKey: string; label: string; deckLabel?: string }; // #838 — see dispatchCore
      timeoutMs?: number;
      childBoundMs?: number; // #1560 — the per-child run bound (spawn-child-bound.ts)
      toolCallCap?: number;
      maxToolCalls?: number;
      toolCallCapGraceTurns?: number;
      /** #1024 — the cycle's abort, and whether the child leads its own group. */
      signal?: AbortSignal;
      processGroup?: boolean;
      sessionRepoRoot?: string;
      onSlow?: OnSlowCallback;
    },
  ) => Promise<DispatchResult>;
  /**
   * #2611 — optional injection point for tests: the ONE same-session follow-up
   * an explore reply gets when it ended its turn with neither an
   * `INTENT-VERDICT:` line nor a `## Spec` block. Production callers omit this
   * and get `spawnExploreReaskChild` (`work-driver-explore-reask.ts`), the same
   * re-ask seam shape the adversarial verdict re-ask carries. Tests that pin
   * what the ask SAID inject a stub; a test that pins the no-ask path injects
   * one that reports it was never reached (`asked: false`), since absence here
   * means the real child, not no ask.
   */
  exploreReask?: ExploreReaskFn;
  /**
   * PR11 — optional injection point for tests: replace the `gh issue view`
   * fetch in runExplore. Production callers omit this; the default
   * shells out via `execp("gh issue view <N>")`. Tests inject a fake to
   * simulate empty bodies / rejected fetches without mocking PATH.
   * Returns `{ stdout: string }` matching the execp shape.
   */
  issueBodyFetcherFn?: (issue: number, cwd: string) => Promise<{ stdout: string }>;
  /**
   * PR12 — when true, `runWorkDriver` skips `readState` and starts from
   * `initialState(issue)`. Set by `commands.ts` when the operator
   * passes `/work N --restart` to wipe a prior terminal cycle's state
   * and run fresh (e.g., after revising the issue body via /plan).
   * This flag only resets the driver's state file — it does NOT clean up
   * branches, worktrees, or an already-open PR. #362's branch-step
   * pre-flight halts when an open PR already covers the issue (#358
   * orphaned by #359). Omitted / false reads the existing state.
   */
  restart?: boolean;
  /** #1468 — `/work N --restart --continue-pr`: continue the issue's open PR. */
  continuePr?: boolean;
  /**
   * #380 — the operator's in-session grant of merge authority, from
   * `/work N --merge`. Merging is the one irreversible act in the cycle and
   * is opt-in: absent this flag the driver falls back to reading the
   * project's `AGENTS.md`, and absent a grant there too it opens the PR and
   * parks as `awaiting-human-merge`. There is deliberately no way to grant
   * authority implicitly — the absence of a prohibition is not permission.
   */
  mergeGrant?: boolean;
  /**
   * #1090 — protected paths the operator granted this cycle with
   * `/work N --allow-protected <path>`. Operator-only, like `mergeGrant`:
   * `start_work_driver` forces it empty, and nothing from the issue, explore
   * or the planner reaches it. The #406 gate reads it from here, never from
   * the state file, which records it only.
   */
  protectedGrant?: readonly string[];
  /**
   * #1362 — the project's `.pi/dirty-root-exempt` list, parsed once per cycle
   * before the branch step. Paths here are not repo-root dirt and are never
   * staged at repoRoot, which is how a tool's own local file
   * (`.claude/settings.local.json`) stops blocking a cycle.
   *
   * Carried on the context rather than read at module scope: up to
   * `PI_ENSEMBLE_PARALLEL_GROUPS` cycles run concurrently in one process and
   * each has its own project, so a shared list would leak exemptions between
   * them. Absent is an empty list — every consumer behaves as it did before
   * the file existed.
   */
  dirtyRootExempt?: readonly string[];
  /**
   * #1362 — set when reading `.pi/dirty-root-exempt` FAILED outright (any error
   * but ENOENT/ENOTDIR), as the error cause. Absent = the file read, or was
   * absent (the ordinary cases). The branch step's dirty-root block folds this
   * into its plumb report so the handoff says "the exemption file could not be
   * read" instead of only "your repo root is dirty"; the cycle log carries the
   * same event.
   */
  dirtyRootExemptReadFailed?: string;
  /**
   * #1427 — injectable process-tree walker for the gate-hang reports, threaded
   * from the verify seams down to `runVerifyCommandGate` and the consolidated
   * probe. Production leaves it unset and the real `ps` walk runs; smoke tests
   * inject one so a report's tree section is an assertion rather than whatever
   * else happens to be running on the host.
   */
  walkProcessTree?: (leaderPid: number) => {
    processes: import("./work-driver-gate-hang.ts").HangProcess[];
    treeUnavailable?: string;
  };
  /**
   * #1292 — the invoking session has no UI (`!ctx.hasUI`, e.g. `pi -p`). A
   * headless cycle opens its PR as a draft by default — nobody is watching
   * the review window — unless `PI_ENSEMBLE_DRAFT_PR` says otherwise.
   */
  headless?: boolean;
  /**
   * How many cycles this invocation runs at once. Set by the queue; the
   * single-issue path leaves it at 1.
   *
   * This is the ACTUAL concurrency of the run, not the configured cap:
   * `/work 123` runs one cycle whatever `PI_ENSEMBLE_PARALLEL_GROUPS` says,
   * and sizing decisions that key off the cap instead would degrade a
   * single-issue run for a pool it is not part of.
   */
  parallelCycles?: number;
  /**
   * #1093 — the operator's checkout read once per /work invocation, before any
   * sibling group started. Stamped as this cycle's start ref when present; the
   * per-cycle locked capture is the fallback (single-issue path).
   */
  invocationStartRef?: string;
  /**
   * Optional injection point for tests: replace runAdversarialLoop with a
   * fake. Production callers omit this — runAdversarial uses the real
   * orchestrator from adversarial.ts. Mirrors `dispatchFn` for symmetry.
   * Added in PR8 alongside the per-workstream adversarial fanout so the
   * smoke tests can validate fanout shape without spawning real Pi
   * children.
   */
  adversarialLoopFn?: (
    params: { diff: string; context: string; workCwd?: string; processGroup?: boolean },
    signal: AbortSignal,
    orchestratorJobId: string,
  ) => Promise<DispatchResult>;
  /**
   * PR17 — optional injection point for tests: replace the shell
   * executor used by verifyStepOutcome (git status / rev-list, the
   * project's verify command, gh pr view). Production callers omit
   * this; the default is `execp`. Mirrors `issueBodyFetcherFn`.
   */
  verifyExecFn?: DriverExecFn;
  /** The verify gate's beat interval — see `work-driver-context-verify-heartbeat.ts`. */
  verifyHeartbeatMs?: VerifyHeartbeatMs;
  /** The verify gate's heartbeat pump seam — see `work-driver-context-verify-heartbeat.ts`. */
  verifyHeartbeat?: VerifyHeartbeatPump;
  /**
   * #1414 — optional test seam for the cap-kill checkpoint's TYPECHECK only
   * (`typecheckWorktree`). Default `execp`; like `verifyExecFn` but NARROWER:
   * the checkpoint's git calls keep calling `execp`, so a fake cannot make
   * `tree: "committed"` a tautology.
   */
  checkpointExecFn?: DriverExecFn;
  /** #1414 r3 — commit-only test seam; documented at its call site. */
  checkpointCommitFn?: DriverExecFn;
  /**
   * Optional injection point for tests: replace runLensReview with a fake.
   * Production callers omit this — runLens uses the real runLensReview.
   * Mirrors `adversarialLoopFn` for symmetry, but returns
   * `LensReviewSummary` (verdict, totalFindings, bySeverity, lenses,
   * findings), NOT `DispatchResult`.
   */
  lensReviewFn?: (opts: {
    diff: string;
    context?: string;
    cwd?: string;
    signal?: AbortSignal;
    processGroup?: boolean;
    evidence?: string;
    threshold?: import("./lens-review.ts").Severity;
    branch?: string;
    pr?: number;
  }) => Promise<LensReviewSummary>;
  /**
   * #280 — optional injection point for tests: replace the vipune write
   * function used by the invariant-removal guard-memory path. Production
   * callers omit this; the default shells out to `vipune add`. Tests
   * inject a fake to assert on argv without forking vipune.
   */
  gvwmWriteFn?: (text: string, opts: { cwd: string; issue: number }) => Promise<{ id?: string }>;
  /**
   * #612 S4 task-b — optional injection point for tests: replace the forge
   * adapter used by `runHandoff`'s in-process gh fallback. Production
   * callers omit this; the driver resolves a fresh `Forge` via
   * `handoffForge` (work-driver-handoff.ts). Tests inject a fake to drive
   * the fallback path without a real `gh` binary.
   */
  forge?: import("./forge.ts").Forge;
  /**
   * @internal / test-only. Optional injection point for tests: replace the
   * merge-authority policy judge built by `judgePolicy` in the merged step.
   * Production callers omit this and get the real `judgePolicy` (a
   * `spawnSpecialist` child); tests inject a fake to distinguish "the doctrine
   * was unreadable" from "the judge is switched off for the whole process" —
   * which is what made the doctrine-denial case vacuous. Mirrors
   * `adversarialLoopFn` / `lensReviewFn`.
   *
   * NOT a host knob. `runHeadless` forwards this field, so an exported-API
   * caller could otherwise speak for the merge-authority gate; `runMerged`
   * honours it only when `PI_ENSEMBLE_FORBID_LIVE_SPAWN=1` (which the offline
   * suite sets) and traces a warning when it does. See `mergeAuthorityJudge`
   * in `work-driver-merged.ts`.
   */
  policyJudgeFn?: import("./work-driver-policy.ts").PolicyJudgeFn;
  /**
   * #1189 — the driver's in-memory terminal state, handed to the caller for
   * the disk-vs-memory divergence check. The state file lives inside the tree
   * agents work in (same user), so the runner needs its own trusted copy.
   * Invoked at most once per cycle, never on a crashed driver; `undefined`
   * means the driver never reached a terminal boundary. Production callers
   * omit this; the headless runner passes one.
   */
  onFinalState?: (state: WorkState) => void;
}

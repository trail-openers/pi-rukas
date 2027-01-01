/**
 * headless/failure — the reason behind a result's `cap`, as stable fields
 * (#1367). A host that acts on WHY a cycle stopped (retry a provider outage on
 * its own, leave a real failure to a person) reads `issues[].failure` instead
 * of the unstable `dispatch-failed*` NDJSON lines or the cap's prose evidence.
 *
 * `kind` is a published, coarse class (FAILURE_KINDS). The finer detail is the
 * failed dispatch's taxonomy `cause` and its bounded, redacted texts. Pure:
 * reads a WorkState, never writes.
 */

import type { DispatchEmptyCause } from "../dispatch-empty-cause.ts";
import type { DispatchFailureCause } from "../types.ts";
import type { WorkStep } from "../workflow-state-events.ts";

/**
 * The published `failure.kind` values. Additive: a new kind does not bump the
 * result schema, so a host treats an unknown kind like `cap`.
 */
export const FAILURE_KINDS = [
  /** A dispatch stopped on a provider error (outage, 429, spend cap, unknown model). */
  "provider",
  /** A time bound ended it: a timed-out or silent child, a verify run, the cycle clock. */
  "timeout",
  /** pi-rukas ended the child on a guard: a loop, the token budget, an abort. */
  "guard",
  /** The child process failed (non-zero exit) with no structured cause. */
  "process",
  /** #1403 — a develop child's ENGINE DIED mid-pass (`the engine stopped
   *  unexpectedly`) and left uncommitted work. Additive: a host treats an
   *  unknown kind like `cap`. */
  "crashed",
  /** The verify gate ran and judged the code (or the base commit) red. */
  "verify",
  /** The system refused to start a process, so the gate never ran. */
  "environment",
  /**
   * #1702 — the FORGE refused the push (`push-refused:<step>`): GitHub push protection
   * or a repository rule rejected the ref's CONTENT. Not re-queueable — the same ref
   * earns the same refusal — and not `cap` either, because something did fail; only a
   * person can allow the flagged content or change the fixtures.
   */
  "forge-refused",
  /** A driver step handler threw. */
  "driver",
  /** `work-lean` only: the REPOSITORY cannot run lean (its `.pi/work.json`, `verify.test` or
   *  roster), refused at `ready` before the issue was read or any model was called. Never an
   *  issue cause; the key a host falls back to another driver on. */
  "setup",
  /** `work-lean` only: the ISSUE carries no `pi-spec v1` block and the run derived none, refused at
   *  `ready` before any model was called. The run ends `not-ready` at exit 11; lean takes a
   *  finished ticket, and the plan driver writes one. */
  "no-spec",
  /** `work-lean` only: the run derives its contract and the ISSUE leaves open something whose answer changes
   *  what is built. Ends `not-ready` at exit 11; `message` is the questions, for a person to answer. */
  "needs-decision",
  /** `work-lean` only: the direct attempt kept nothing, so the run handed back (exit 10). `message` is the
   *  step's own reason. */
  "direct-empty",
  /**
   * `work-lean --continue-pr` only: the entry path found no OPEN pull request to adopt — no forge
   * adapter, an unreadable forge, or no open PR on the issue's branch. Additive word; the operation
   * stopped before it touched a branch, so it is refused (exit 40), not a code judgement.
   */
  "no-open-pr-for-issue",
  /**
   * `work-lean --continue-pr` only: the pull request's head branch is no longer on origin, so there is
   * nothing to bring the base into. Additive word; refused (exit 40).
   */
  "branch-gone",
  /**
   * `work-lean --continue-pr` only: bringing the base into the adopted PR's branch did not come back
   * clean — a genuine merge conflict left nothing half-merged behind. Additive word; refused (exit 40).
   */
  "base-conflict",
  /** No failure: the cap's own rule stopped the cycle (a round cap, a park, awaiting merge). */
  "cap",
] as const;

export type FailureKind = (typeof FAILURE_KINDS)[number];

export interface ResultFailure {
  kind: FailureKind;
  /** The step the failure belongs to (the result's `failedStep`). */
  step?: WorkStep;
  /** The failed dispatch's role, or the role a guard cap names. */
  role?: string;
  /** The failed dispatch's root cause, as the driver's retry router classified it. */
  cause?: DispatchFailureCause | DispatchEmptyCause;
  /** The lean dispatch's closed-set empty-output cause, when one was recorded. */
  dispatchCause?: DispatchEmptyCause;
  dispatchCauseDetail?: string;
  /** One bounded plain-text sentence: why it stopped. */
  message: string;
  /** The provider's own error message (bounded, redacted). */
  providerMessage?: string;
  /** The end of the failed child's output (bounded, redacted). */
  errorTail?: string;
  /** How pi-rukas ended the child (`timeout`, `inactivity`, `loop`, …). */
  killCause?: string;
  /** The failed child's exit code, when it exited. */
  exitCode?: number | null;
  /** The cap's evidence (bounded, redacted). */
  evidence?: string;
}

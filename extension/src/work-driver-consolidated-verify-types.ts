/**
 * #1421 — the result shape of the consolidated develop-time verify, split out
 * of `work-driver-consolidated-verify.ts` (which had reached the 500-line cap).
 *
 * It lives here alone because the shape is the module's public contract: the
 * outcome reporter (`work-driver-consolidated-verify-report.ts`) and the smoke
 * tests both import it, and `kind` is what lets them distinguish a genuine
 * cherry-pick conflict from a dirty-root refusal from a build-residue
 * decline — see the field comments for why each distinction exists.
 */

import type { ConsolidatedVerifyRetryDecision } from "./work-driver-consolidated-verify.ts";
import type { DirtReason } from "./work-driver-dirty-root-classify.ts";
import type { ResolvedVerifyEnv } from "./work-driver-verify-env-fault.ts";
import type { AlreadyVerifiedTree } from "./work-driver-verify-tree.ts";
import type { GatePass } from "./workflow-state-schema-gate-reuse.ts";

/**
 * The options for the consolidated verify (the locked wrapper and the
 * unlocked body share this shape; the wrapper only adds the integration
 * lock, the body does the work). Defined ONCE so the two signatures
 * cannot drift.
 */
export interface ConsolidatedVerifyOpts {
  repoRoot: string;
  baseSha: string;
  branchName?: string;
  worktrees: Record<string, string>;
  scratchDir: string;
  verifyCmd: string;
  timeoutMs: number;
  /**
   * #1509 — the knob the timeout failure for THIS run names. The develop gate
   * and the commit-pr seam bound the same command with different knobs, and
   * the reporter must name the one that actually governed the run rather than
   * deriving it from the step name. Absent = the suite tier's knob.
   */
  suiteTimeoutKnob?: string;
  /**
   * #1509 — the fast tier's own bound, when the caller resolved one. Present
   * means the consolidated timeout failure names the SUITE knob for the full
   * command and the FAST knob for a fast-tier kill; absent means the caller
   * kept the pre-#1509 shared-bound shape and the reporter says nothing about
   * a fast-tier budget it did not set.
   */
  fastTierTimeoutMs?: number;
  /**
   * #1427 — called with the path of the hang report this run persisted, so the
   * caller can record it structurally on the cap-hit event. Absent = the caller
   * wants no report written (nothing is then written for the consolidated run).
   */
  onGateHangLogPath?: (logPath: string) => void;
  /**
   * #1427 — injectable process-tree walker for the hang report (tests).
   */
  walkProcessTree?: (leaderPid: number) => {
    processes: import("./work-driver-gate-hang.ts").HangProcess[];
    treeUnavailable?: string;
  };
  /**
   * #1362 — the cycle's `.pi/dirty-root-exempt` list. Applied to the repoRoot
   * dirty-root preflight below only: the cherry-pick and staging that follow
   * run on the driver's own integration branch and are unchanged.
   */
  dirtyRootExempt?: readonly string[];
  workstreamBaseShas?: Record<string, string>;
  /**
   * #1240 — the tree that just PASSED the per-worktree verify, established
   * by the caller (`verifyTreeId(worktree)`), plus the worktree it came from
   * (the skip note names it). When the cherry-picked probe turns out to be
   * that SAME tree, running the verify command again at repoRoot proves
   * nothing, so it is skipped and the equality is reported as `skipped`.
   * The caller passes this only for the shape where the duplication exists —
   * one workstream with every per-worktree verify green; absent otherwise.
   * Read failure on either side means no skip (fail closed toward running).
   */
  alreadyVerifiedTree?: AlreadyVerifiedTree;
  /**
   * #2679 — the environment the project's verify command runs with, and what
   * the driver resolved its executables from. Resolved by the caller (it owns
   * the worktree map) and computed ONCE per gate call, so the first run and
   * the flake re-run exec with the identical `{cwd, env}` pair. Absent = the
   * driver's scrubbed child env with executables resolved from `PATH` — the
   * base behaviour, which is what the switch's off arm must still produce.
   */
  envResolver?: () => ResolvedVerifyEnv;
  retry?: {
    canRetry: boolean;
    onRecover: (evidenceTail?: string) => void;
    onFirstFailure?: (
      rawFailure: string,
    ) => { allowed: boolean; decision: ConsolidatedVerifyRetryDecision } | undefined;
  };
}

export type ConsolidatedVerifyResult =
  | {
      status: "passed";
      applied: string[];
      /**
       * #1240 — the verify command was NOT run because the cherry-picked
       * probe is byte-identical to the tree that just passed the per-worktree
       * verify. Set to the `{treeHash, worktree}` the caller supplied; the
       * caller renders the visible note from it. Absent on every real run.
       */
      skipped?: AlreadyVerifiedTree;
      /**
       * #1415 — the WHOLE gate pass was reused, not merely the duplicate run
       * inside it. `applied` is empty because the probe was never built: the
       * caller had already proved that the cycle's tree, the verify command and
       * the bound all match a pass the driver recorded, and that every
       * workstream holds a current green for the same triple. Kept distinct
       * from `skipped` because the claim an operator checks differs: for
       * `skipped`, the picks happened and only the command did not; here nothing
       * ran, so `applied` being empty is the expected shape and not a workstream
       * that "contributed nothing".
       */
      reused?: GatePass;
      recovered?: boolean;
      retryDecision?: ConsolidatedVerifyRetryDecision;
      /**
       * #841 — the absolute path of the run1 log (the consolidated first
       * run that failed and was recovered by the flake re-run). Present only
       * on `recovered: true` results; the caller surfaces it in the recovery
       * note. Absent on a passing run that never failed and on a failed
       * result (where `logPath` on the failed shape carries the run that
       * ended the run).
       */
      logPath?: string;
    }
  | {
      status: "failed";
      detail: string;
      retried?: boolean;
      recovered?: boolean;
      retryDecision?: ConsolidatedVerifyRetryDecision;
      /**
       * #841 — the absolute path of the LAST consolidated-verify run's raw
       * log (the run2 log when `retried === true`, the run1 log otherwise).
       * `undefined` when the write failed (unwritable scratch dir, etc.) —
       * the caller then says the log is unavailable in the evidence string.
       * The ticket asks the path to appear in the cap-hit evidence, so it
       * is threaded here rather than regexed out of `detail`.
       */
      logPath?: string;
      /**
       * #841 — the RAW failure stream of the run that ended the run (the
       * run2 raw stream when `retried === true`, the run1 raw stream
       * otherwise), carried structurally so the caller's classifier reads
       * the same shape a single-run failure reads — without parsing the
       * log path / restore claim back out of `detail` prose.
       */
      rawFailure?: string;
      /**
       * #2679 — what the driver resolved the run's executables from: the
       * source worktree's own `bin`, or `PATH`. LABELLED as the driver's
       * resolution by the renderer that prints it — the command runs under a
       * shell, so the driver never observes the interpreter it exec'd, and a
       * reason that claimed an observed interpreter path would be a claim
       * about bytes the run never printed.
       */
      interpreter?: string;
      /**
       * #2679 — a path the resolved environment points at that does not exist
       * here: the `.venv` interpreter's (or the project test runner's) shebang
       * named a tree that is gone. Reported in the fault's own sentence rather
       * than used silently, because a link into a deleted worktree is the one
       * environment fault the operator can fix without rebuilding anything.
       */
      staleInterpreter?: string;
      /**
       * True when the run that ended the run was KILLED at `timeoutMs`
       * rather than exiting non-zero. Its stream stops wherever the kill
       * landed, so it carries no verdict about the code: the caller reports
       * the bound, not an assertion extracted from a truncated stream.
       */
      timedOut?: boolean;
      /**
       * #1427 — the path of the persisted gate-hang report for this run (the
       * still-running test names, the process tree captured at the kill, the
       * output tail). Present only when the run that decided this outcome was
       * KILLED at `timeoutMs` AND the write succeeded — absence means either no
       * kill or an unwritable scratch dir, and the caller's failure string says
       * so rather than naming a file that is not there.
       */
      hangLogPath?: string;
    }
  // #725 — the caller distinguishes a genuine cherry-pick / patch-apply
  // conflict from a dirty-repoRoot preflight refusal via `kind`, not by
  // regexing the `detail` prose (a reworded message used to silently
  // re-route the refusal to the conflict cap). The unlocked body below
  // returns this same shape in both cases.
  // `host` — the consolidation was never attempted because the host could
  // not fork (`/bin/sh: 1: Cannot fork`, `spawn … EAGAIN`). It rides on the
  // refusal shape because nothing was combined or verified, but it is NOT a
  // conflict: a single-workstream cycle was told "two workstreams edited the
  // same lines" when the only thing that failed was `git status`.
  // #1421 — `build-residue`: the gate DECLINED to refuse. The root carried
  // only untracked paths git itself declares ignored (cargo's `target/`, a
  // bundler's `dist/`, the driver's own scratch) — build output, not content a
  // checkout can move or a staging read can sweep. The consolidated run went
  // ahead, and the outcome is reported so the caller can give the cycle an
  // environment cap rather than `verify-failed:develop`. Distinct from
  // `dirty-root` (real dirt — the batch is still refused) and from `host`.
  | {
      status: "conflict";
      detail: string;
      kind: "conflict" | "dirty-root" | "host" | "build-residue";
      /** The residue paths, unquoted. Present on `build-residue` only. */
      residuePaths?: string[];
      /** Why each path is not this cycle's problem, same order. */
      residueReasons?: DirtReason[];
      /**
       * #1421 fix round — TRUE only when the root held NOTHING but residue:
       * every non-residue line the gate considered had already been dropped as
       * driver-managed or configured-exempt, so the residue alone is why the
       * batch was declined. A decline sitting beside dirt the gate charged, or
       * one unblocked by an exemption, does NOT carry the environment cap —
       * which is why the caller reads THIS field instead of matching a
       * substring out of `detail` (an operator path named
       * `build/[build-residue].log` is prose the router must never route on).
       */
      buildResidueOnly?: boolean;
      /**
       * #813 — WHICH workstream's pick failed, when the batch aborted on a
       * cherry-pick. Carried structurally (never regexed out of `detail`) so
       * the reporter states what was observed — the pick that failed, and
       * what applied cleanly before it — rather than asserting that two
       * workstreams edited the same lines and the decomposition is
       * incoherent. `undefined` for the other conflict `kind`s.
       */
      conflictedWorkstream?: string;
      /**
       * #813 — workstreams whose picks applied cleanly before the aborting
       * pick. Absent when the batch never got that far or the read failed.
       */
      appliedBeforeConflict?: string[];
      /**
       * #813 — the file git named for the aborted pick, extracted by the
       * batch itself. Structured so the reporter can name the colliding file
       * (and recognise it as a sibling's declared path) without parsing an
       * arbitrary `detail` string, which would let the message decide the
       * diagnosis.
       */
      conflictedFile?: string;
    };

/**
 * workflow-state-validate — the known `WorkEvent` kinds, checked complete
 * against the union at compile time (#986).
 */

import type { WorkEvent } from "./workflow-state-events.ts";

/**
 * Known event kinds — a literal `as const` tuple (narrower than the
 * pre-#986 `readonly WorkEventKind[]`, which proved each entry was a valid
 * kind but not that the list was complete — the silent-resume-refusal bug
 * this issue fixes). The headless NDJSON line check reads it. Value-level
 * consumers that need the wider `readonly unknown[]` shape (e.g. for
 * `.includes`) should cast: `(KNOWN_EVENT_KINDS as readonly unknown[])` — the
 * literal tuple type is intentionally not widened here.
 *
 * The compile-time exhaustiveness assertion below (`[MissingEventKinds]
 * extends [never]`) makes tsc fail, naming the missing kind, if any
 * `WorkEvent` union member is added without also being listed here — the
 * src-side half of the guard; the smoke test in
 * smoke-tests/test-work-event-kinds-completeness.ts is the offline runtime
 * half (it is not type-checked by extension/tsconfig.json, so the
 * src-side assertion is the authoritative guard).
 */
export const KNOWN_EVENT_KINDS = [
  "step-started",
  "dispatch-started",
  "dispatch-completed",
  "dispatch-failed-provider",
  "dispatch-failed",
  "adversarial-approved",
  "adversarial-rejected",
  "adversarial-round",
  "adversarial-workstream-outcome",
  "adversarial-skipped-empty-diff",
  // #1114 — the adversarial→develop routing record and the fix pass's applied marker.
  "adversarial-fix-requested",
  "adversarial-fix-applied",
  "lens-approved",
  "lens-issues-found",
  "lens-skipped-empty-diff",
  // #1094 — explore re-dispatched once after a completed reply had no `## Spec`.
  "explore-retried",
  // #2611 — the one same-session follow-up an explore reply gets when it ended on
  // a status line, and the record of which path produced the spec. Omit either
  // and a cycle that logged it refuses to resume (#986's shape).
  "explore-reasked",
  "explore-spec-source",
  // #654 — the empty-diff re-dispatch marker; no step field (it names the
  // review round + worktree instead), so the validator's step check skips it.
  "lens-fix-empty-resend",
  // #1852 — the lens-fix step's own record that this round's fence could NOT be
  // built (a pre-dispatch git read failed, or no workstream records the lens
  // tree). The adversarial gate reads its absence-or-presence to tell "this
  // state never had a fence to enforce" from "the fence was lost on the way
  // here", so an unreadable fence is never silently skipped. No step field (it
  // names the round + tree), so the validator's step check skips it.
  "lens-fix-fence-unavailable",
  "cap-hit",
  "plumb-report",
  "step-back-triggered",
  "step-back-completed",
  "handoff-emitted",
  "ci-status",
  "merged",
  "branches-fanned-out",
  "branch-completed",
  "branches-converged",
  "verify-full-status",
  // #782 — the consolidated-verify gate's single-retry recovery marker.
  "verify-flake-recovered",
  // #1240 — the consolidated-verify gate skipped its run because the probe
  // tree is the tree the per-worktree verify already judged. A fast `develop`
  // must be explainable from the state file.
  "consolidated-verify-skipped",
  // #1415 — one EXECUTED run of the driver's verify gate, with its duration
  // and command. Absent from the tuple, a resumed cycle halts on the very
  // event that says what the gate cost (#986's shape). Its `step` is a
  // WorkStep so the validator's step check covers it; `target` is not a
  // discriminant the validator knows, so it carries no unknown-value check.
  // #1404 — the consolidated verify failed and the cycle pushed anyway, because
  // every failing test is red at the cycle's base commit too. The one shape
  // where a red gate does not stop the push, so the state file must carry it.
  "consolidated-verify-pre-existing",
  // #1415 — the develop gate's verify run, bracketed so its time is visible.
  "verify-started",
  "verify-completed",
  // The beat between them, so a host watching the progress stream can tell a
  // long gate from a dead cycle. Absent from the tuple, a cycle that logged a
  // beat refuses to resume (#986's shape). Its `step` is a WorkStep so the
  // validator's step check covers it.
  "verify-heartbeat",
  // #2450 — what the #1647 test selector decided for a develop round. Absent
  // from the tuple, a resumed cycle halts on the one event that says whether the
  // gate ran a selection or the whole suite (#986's shape).
  "verify-select",
  // #558 — the branch step's worktree provisioning record (the driver writes
  // it when it symlinks dependencies into a fresh worktree). Absent from the
  // tuple, a cycle that crashed after provisioning refused to resume.
  "worktree-provisioned",
  "widening-scan",
  "memory-write",
  "memory-inject",
  // #741 — the converge gate's one-shot corrective dispatch marker.
  "converge-redispatch",
  // #625 — the develop step's safety-net commit record (the driver writes it
  // when it commits a workstream's in-scope work on a cap/failure exit).
  "safety-net-commit",
  // #1391 — the step-retry clean record (save, keep or refusal of a lost tree).
  "retry-tree-clean",
  // #674 — the handoff consolidation record (the driver writes it when it
  // consolidates parallel workstreams into a single handoff).
  "handoff-consolidated",
  // #735 — the branch step's leftover-worktree handling record (the driver
  // writes it when it adopts or removes a stale .worktrees/ entry).
  "worktree-leftover-handled",
  // What explore did with the host's comments blob.
  "issue-comments",
  // #849 — the develop fence recovery marker (discarded SHA + owners).
  "fence-recovery-started",
  // #1846 — the adversarial fix pass's out-of-fence files were preserved and
  // reverted by the driver so the pass continues instead of parking. Absent
  // from the tuple, the fix pass halts on its own revert record.
  "fix-pass-strays-reverted",
  // #1405 — the develop gate admitted an issue-fenced path from the issue's Test surface.
  "fence-lifted",
  // #844 — the branch step's stale-local-branch reset record (old + new tip).
  // Absent from the tuple, EVERY restarted cycle that resets a stale branch
  // halts on its own re-entry (the fix manufactures the corruption it
  // exists to prevent).
  "branch-reset",
  // #799 — the slow-run crossing record (one per threshold crossing of a
  // driver dispatch, written between dispatch-started and
  // dispatch-completed). A state file written by a newer driver must
  // resume on an older one's reader without halting on an unknown kind.
  "dispatch-slow",
  // S4a (#1162) — the interrupt record (SIGTERM / SIGINT via markInterrupted).
  "interrupted",
  // The session-shutdown record. Absent from the tuple, the one cycle this
  // event promises is resumable would refuse to resume.
  "cycle-interrupted",
  // A residual-findings disclosure that did not reach the PR (and whether the
  // issue got it instead).
  "lens-residuals-post-failed",
  // #1398 — a residual-findings disclosure that DID reach the PR, keyed on the
  // reviewed patch: the fact the draft-ready gate holds on.
  "lens-residuals-posted",
  // #1652 — the plan step's refused report_workstream calls.
  "workstream-calls-refused",
  // #1667 — the develop step's corrective round, one record per dispatched workstream.
  "corrective-round",
] as const;

// #986 — compile-time exhaustiveness. If the `WorkEvent` union gains a kind
// not listed above, `MissingEventKinds` becomes that literal and the
// `[MissingEventKinds] extends [never]` constraint fails with a tsc error
// naming the kind (e.g. `Type '"lens-issues-found"' is not assignable to
// type 'never'`). A plain `extends` would not fire: the conditional is
// evaluated against a naked `never`, and `never extends [never]` is true,
// so wrapping both sides in tuples is what makes an empty missing-set and a
// non-empty one diverge.
type MissingEventKinds = Exclude<WorkEvent["kind"], (typeof KNOWN_EVENT_KINDS)[number]>;
const _eventKindExhaustive: [MissingEventKinds] extends [never] ? true : MissingEventKinds = true;
void _eventKindExhaustive;

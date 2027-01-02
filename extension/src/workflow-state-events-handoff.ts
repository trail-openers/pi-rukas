/**
 * /work workflow state — handoff event fragments.
 *
 * Same seam pattern as workflow-state-events-provision.ts and
 * workflow-state-events-leftover.ts: a pure event-type fragment composed into
 * the closed `WorkEvent` union in workflow-state-events.ts by name. Split out
 * there so that growing a handoff event (the #775 `delivery` provenance
 * field, added by its own workstream) lands in this dedicated module rather
 * than inflating workflow-state-events.ts toward the §12 500-line hard cap.
 *
 * Behaviour-neutral: the field names, discriminants and optionality below are
 * byte-identical to the inline union members they replace, so every reader
 * (work-status, work-driver-handoff-message, the recovery renderers, the
 * schema validator's kind check) and every inline constructor in the smoke
 * tests is unchanged.
 */

import type { GateIntegrityEvent } from "./types.ts";

/**
 * Step 7g — the handoff artifact was emitted. `commentUrl` / `labelApplied`
 * carry what the driver actually delivered (ops dispatch or the in-process
 * forge fallback); the `consolidated*` fields record the #674 pre-handoff
 * worktree consolidation outcome so the renderers can print either the
 * branch-contains-the-work path or the accurate per-worktree fallback.
 */
export type HandoffEmittedEvent = {
  kind: "handoff-emitted";
  at: number;
  /** GitHub URL of the handoff PR/issue comment. */
  commentUrl?: string;
  labelApplied: boolean;
  /**
   * #775 — how the recorded comment/label state was established. Absent on
   * events written before #775 (readers must treat absent as "unknown —
   * trust the fields, don't trust the provenance"). #1327 — `host`: the
   * handoff channel was the host's (`PI_ENSEMBLE_HANDOFF_CHANNEL=host`), so
   * nothing was posted and no label applied by design, not by failure.
   */
  delivery?: "dispatch" | "fallback" | "host";
  /**
   * #1696 — the host channel DECLINED the label rather than failing to apply it.
   * `needs-human-attention` is the host's to apply on that channel, so
   * `labelApplied: false` there is a contract, not an outage — and a host that
   * reads only `labelApplied` cannot tell the two apart. Set on a host handoff
   * and on nothing else; the covered caps' `delivery: "host"` remains the
   * channel marker.
   *
   * #2173 (C4) — `"issue-closed"` is the other decline: a person CLOSED the
   * issue (#1472), so applying the attention label would be noise. Written by
   * `makeHandoffEmittedEvent` from the cycle's `handoffLabelSkipped` marker, so
   * the decline is recorded by the producer rather than inferred by each
   * renderer from `labelApplied: true` alongside no apply. Every label line is
   * derived from this field and the per-target fields together, never from the
   * aggregate alone — which is what let one handoff print both "label applied:
   * NOT applied" and "the label was applied".
   */
  labelSkipped?: "host-channel" | "issue-closed";
  /**
   * Set when a freshly re-resolved park matched the one a previous cycle
   * already reported (same cap, same reason, same issue text): no new comment
   * was posted, and `commentUrl` is the earlier park's. `at` is when that
   * earlier park was first reported. See work-driver-park-memory.ts.
   *
   * #1743 — `commentUrl` is OPTIONAL: a host-channel park posts no comment at
   * all, so a repeat of one has an earlier report to point at and no URL. A
   * renderer must print the no-URL form rather than the word `undefined`.
   */
  repeatOf?: { at: number; commentUrl?: string };
  /**
   * #1743 — this park repeats one already recorded: how many cycles have
   * parked this (cap, reason, issue text), when the first did, and the handoff
   * marker the last one published. Absent when this park is the first of its
   * kind. The headless result carries it verbatim as `handoff.repeat`.
   */
  repeat?: { count: number; firstAt: number; marker: string };
  /** Path to the handoff markdown body (PR5; back-compat with PR4 events). */
  handoffBodyPath?: string;
  /**
   * #1327 — the handoff body itself (marker line first), so the headless result
   * never depends on the file at `handoffBodyPath`, which a failed write leaves
   * missing and a later cycle overwrites.
   *
   * REQUIRED (#1820 round 3), to match `makeHandoffEmittedEvent`, which has never
   * accepted a missing body: the builder and the type had to agree about the one
   * field the host channel's whole delivery depends on. It is the bytes the driver
   * seam judged, and on a refused handoff it is the only copy of the report the
   * host ever gets — an optional field there invites a producer that drops it and
   * a park that silently vanishes (#1743's whole point). No event on disk can
   * predate it, because every writer went through the builder.
   */
  body: string;
  /**
   * #1820 — the handoff body was REFUSED by the hygiene seam, so no comment was
   * posted and no delivery provenance may be asserted. Carries the matcher's
   * category and line ONLY: the matched term is the private text itself and must
   * never reach a record a reader sees. Absent on every handoff that posted, and
   * on every event written before this field existed.
   */
  bodyRefusal?: string;
  /**
   * #798 — the explicit target object type of the handoff artefacts (where
   * the comment was posted). A reader must not have to infer this from the
   * comment URL or a sibling `prNumber` field.
   */
  targetType?: "issue" | "pr";
  /** #798 — the number of the target object. */
  targetNumber?: number;
  /**
   * #798 — per-target label verification. When the cycle labels both the
   * issue and the PR (option a, #798), this records whether the ISSUE label
   * was verified on the issue. Absent when only the issue was targeted.
   */
  issueLabelApplied?: boolean;
  /** The forge's redacted, 500-character-bounded reason when the issue label leg failed. */
  issueLabelReason?: string;
  /** #798 — per-target label verification: the PR label. Absent when no PR exists. */
  prLabelApplied?: boolean;
  /** #674 — true when the driver consolidated the work onto the branch before rendering. */
  consolidated?: boolean;
  /** #674 — the feature branch the work was consolidated onto (success only). */
  consolidatedBranch?: string;
  /** #674 — workstream ids whose committed work landed on the branch. */
  consolidatedWorkstreams?: string[];
  /** #674 — why consolidation degraded to the per-worktree fallback. */
  consolidationReason?: string;
  /**
   * #1421 fix round — the producer's own reason when consolidation was
   * DECLINED (dirty root, cherry-pick conflict, git error, lock failure),
   * carried on the `handoff-emitted` event, which `/work-status` reads for its
   * `consolid:` line. This is the single carrier: the driver's reason is NOT
   * also written onto the `handoff-consolidated` event, because a field no
   * writer sets and no reader reads is a second place for the same fact to go
   * stale.
   */
  degradedReason?: string;
  /** Reviewer gate-integrity events, distinct from the handoff's verdict. */
  gateIntegrityEvents?: GateIntegrityEvent[];
};

/** #674 — the driver consolidated the parked work onto the feature branch. */
export type HandoffConsolidatedEvent = {
  kind: "handoff-consolidated";
  at: number;
  /** #674 — the feature branch the work was consolidated onto. */
  branchName: string;
  workstreams: string[];
  /**
   * #968 — the verified-restore claim: whether repoRoot was restored to
   * the checkout it was on before consolidation, or why the restore failed
   * (the `restoreClaim` "repoRoot was NOT restored: …" shape). Absent on
   * events written before #968 — readers must treat absent as "restore not
   * recorded" and never as "restored".
   */
  restoreClaim?: string;
};

/**
 * PR6 — runLens skipped child dispatch (empty diff); paired with a
 * synthesised `lens-approved` so the driver advances. Avoids #533
 * hallucinated findings on empty context.
 */
export type LensSkippedEmptyDiffEvent = {
  kind: "lens-skipped-empty-diff";
  at: number;
  round: number;
};

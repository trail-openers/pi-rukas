/**
 * #540 — consolidation-gate types + reader-facing adapters. Split from
 * workflow-state-schema.ts (AGENTS.md §12 file-size limit).
 *
 * `ConsolidationVerdict` is the per-workstream subsumption-aware verdict
 * produced by `verifyConsolidation` (work-driver-verify.ts).
 * `IncompleteConsolidation` is the persisted shape of
 * `pipelineState.incompleteConsolidation` — extended over the pre-#540
 * `Array<{ id, paths }>` shape to record BOTH sides of the gate
 * (missing verdicts + `filesPresent`).
 */

/**
 * #540 — the subsumption-aware consolidation verdict of a single workstream
 * from `verifyConsolidation` (work-driver-verify.ts). A workstream is
 * `complete` when EVERY declared path is in the committed diff OR is
 * declared by a sibling whose ENTIRE declared path set is present (full-set
 * subsumption — a partial sibling cannot cover another workstream's path).
 * `uncovered` is the same, with `uncoveredPaths` naming exactly which
 * declared paths the rule could not cover. `unverifiable` is the honest
 * third state: no declared paths (the planner gave nothing to verify) or the
 * diff read itself failed (best-effort — a transient git issue must not
 * false-alarm the whole cycle).
 *
 * #875 — the `uncovered` member carries a per-workstream `dirty` flag,
 * computed ONCE at gate time from the worktree's `git status --porcelain`
 * (modified + untracked). The handoff renderers read ONLY this persisted
 * field — never a live git call — and claim "uncommitted on disk" only
 * for workstreams with `dirty: true`. Absent on state files written before
 * #875 (and on `complete`/`unverifiable`); readers must tolerate
 * the absence (legacy verdicts render with the pre-#875 unconditional
 * wording via the reader adapters' `?? true` default).
 */
export type ConsolidationVerdict =
  | { id: string; status: "complete" }
  | { id: string; status: "uncovered"; uncoveredPaths: string[]; dirty?: boolean }
  | { id: string; status: "unverifiable"; reason: string };

/**
 * #540 — `pipelineState.incompleteConsolidation`. Extended (not replaced)
 * over the pre-#540 shape `Array<{ id, paths }>`: it now records BOTH sides
 * of the gate — the per-workstream verdicts (missing AND covered) AND
 * `filesPresent`, the committed file list the handoff renders so the
 * operator sees what actually shipped. State files written before this
 * change carry the bare array; the reader adapters tolerate both. New
 * writes always use this shape. `validateDiscriminants` validates the
 * `status` discriminant rather than smuggled ad-hoc fields (#533's rule).
 */
export interface IncompleteConsolidation {
  /** Per-workstream verdicts — only workstreams the gate could NOT verify
   *   as covered (uncovered) or could not verify at all (unverifiable).
   *   Complete workstreams are implied by the rest of the workstream map.
   *   Legacy entries in state files (pre-#540 shape) may lack `status`/
   *   `uncoveredPaths`/`reason` — readers must not be written against
   *   that; see `missingWorkstreamsFromConsolidation` for the tolerant
   *   reader adapter. */
  verdicts: ConsolidationVerdict[];
  /** The committed file list (`git diff --name-only origin/<base>..HEAD`).
   *   Absent for state files written by the pre-#540 writer (legacy
   *   `paths`-only shape, no `filesPresent` key at all). */
  filesPresent?: string[];
}

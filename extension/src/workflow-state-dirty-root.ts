/**
 * #1362 — the `.pi/dirty-root-exempt` provenance record.
 * Split out of workflow-state-schema.ts / workflow-state-validate.ts
 * (AGENTS.md §12 file-size limit), the same seam #540 used for
 * `ConsolidationVerdict`.
 *
 * `DirtyRootExemptBaseline` is the provenance record the restore claim reads to
 * tell a cycle's own `??` output apart from a tool file that was already sitting
 * in an exempt prefix when the cycle started. A post-reset `??` cannot answer
 * that — the abort path's mixed reset turns the cycle's staged-new files into
 * `??`, the same code a stray carries — so the branch step snapshots the exempt
 * paths that were untracked at cycle start, and the claim spares a path only
 * when it appears here. Absent means NOTHING is claim-exempt (fail-closed):
 * a claim that over-names is a dismissible false alarm; one that under-names
 * says "verified restored" over the cycle's own work.
 *
 * Written once per cycle and never recomputed — a later snapshot would bless the
 * cycle's output as pre-existing.
 */

/** `pipelineState.dirtyRootExemptBaseline`: repo-relative untracked paths
 *   under an exempt prefix, as they stood when the cycle began. Sorted, unique,
 *   at most 500 entries (the producer records nothing past the cap rather than
 *   a truncated list). */
export type DirtyRootExemptBaseline = string[];

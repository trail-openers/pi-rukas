/**
 * lib/dispatch-cwd-census — the tables the dispatch-cwd census judges, and the counter.
 *
 * Split out of `test-dispatch-cwd-audit.ts` along the seam AGENTS.md §12 names: the test owns the
 * assertions and the allowlist of repoRoot-intentional sites, this file owns the per-file
 * declarations the census compares counts against, and the counting itself. A new dispatch site is
 * declared here; the test still fails on an undeclared file or a stale count.
 *
 * A file's census count must EQUAL the count its declaration accounts for: more call sites than
 * declared means an undeclared new site; fewer means the declaration is stale (a site moved or was
 * deleted without updating the canary).
 */

/**
 * The spawn seams whose call sites the census counts. A file that calls any of these is a dispatch
 * site unless it is allowlisted, declared below, or seam plumbing.
 */
export const SEAM = /\b(?:dispatch|dispatchCore|dispatchFn|spawnSpecialist|runSingleDispatch)\(/;

/**
 * The /work driver's dispatch seams, per file — one entry per site, with the cwd that pins it.
 */
export const AUDITED: Record<string, number> = {
  "work-develop-run.ts": 2, // developer + speculative explore (dependents go through runOneWorkstream)
  "work-driver-converge-gate.ts": 1, // the corrective re-dispatch
  "work-driver-lens-fix.ts": 1, // the lens-fix runSingleDispatch (the review is an exec)
  "adversarial-phase.ts": 1, // makeRunPhase's inner spawn — cwd threaded by the fan-out
  "lens-review-child.ts": 1, // the lens child — cwd: runOpts.cwd, set by the lens review seam
  "work-driver-explore-dispatch.ts": 1, // runExplore (the integration-point read, no cwd)
  "work-driver-commit-fallback.ts": 1, // #861 — the ops-fallback commit-pr dispatch, pinned to the integrate worktree (cwd: integratePath)
  "work-develop-fence-recovery-run.ts": 1, // #849 — the fence recovery's single re-dispatch, pinned to the violator's worktree
  "work-develop-fence-merge.ts": 1, // #1005 — the merge-and-retry's re-dispatch of the MERGED workstream, pinned to that worktree
  // #1044 splits: the two /plan + /research sites the split moved out of their NON_WORK_DRIVER
  // homes. Both carry an explicit cwd on the spec — canaries in the test, in the shape every other
  // cwd-audited file has.
  "plan-driver-gate.ts": 1, // the gap gate's bounded reviewer dispatch — cwd: args.repoRoot (the plan run has no worktree)
  "research-angle.ts": 1, // one retrieval angle — cwd: ctx.repoRoot, threaded by research-driver.ts
  "work-driver-corrective-round.ts": 1, // #1667 — the corrective developer, pinned to the failing workstream's own worktree (cwd: t.cwd)
  "issue-spec-check.ts": 1, // the approved-spec check child — cwd: input.worktree, the PR's tree
  "work-driver-plan-quality-corrective.ts": 1, // #1756 r2 — the one-shot plan corrective (repoRoot-intentional; see the allowlist row)
  // The oracle repair round's seat: the spec (cwd included) is built HERE, at the tree the round
  // reset and the fence roots, so this is the site and `oracle-repair-wiring.ts` is the wrapper.
  "oracle-repair-dispatch.ts": 1, // the repair seat — cwd: wt, the specify worktree reset to the judged commit
  // #2676 — the direct attempt's seat: the spec (cwd included) is built HERE, at the specify
  // worktree the step's fold commits to. `lean-direct-handler.ts` is the wrapper below.
  // #2676 — the direct attempt's seat, and #2989's one fix round on the head's own red gate. Both
  // seats are in the step, both are pinned by a canary in the test, and both run in the run's own
  // specify worktree — the round repairs the bytes the attempt wrote, so it cannot work anywhere else.
  "lean-direct-step.ts": 2, // the direct seat + the own-gate fix round — cwd: wt, the run's specify worktree
  // The direct proof review's one reviewer: the spec (cwd included) is built HERE, at the scratch
  // worktree detached at the reviewed head — never the run's worktree.
  "lean-direct-proof-review.ts": 1, // the proof reviewer — cwd: scratch
  // #2751 — the proof-fix loop's two children, each with a canary in the test. The witness child only
  // writes checks, so it works in the review's scratch tree at the reviewed head. The fixer's change is
  // what the driver folds and publishes, so it works in the run's own specify worktree.
  "lean-direct-proof-witness.ts": 1, // the witness child — cwd: scratch
  "lean-direct-proof-fix.ts": 1, // the fixer — cwd: wt, the run's specify worktree
};

/**
 * The /plan and /research drivers' seams — outside the /work driver's scope for this audit (their
 * own cwd hygiene is a separate concern). Their call sites are exempt from the count-matching.
 */
export const NON_WORK_DRIVER = new Set([
  "plan-driver.ts",
  "plan-gaps.ts",
  "plan-investigate.ts",
  "research-driver.ts",
]);

/**
 * The seam's own plumbing: files that DEFINEx a seam or forward a caller's spec (cwd included)
 * without deciding where a child runs, so they hold no dispatch site of their own.
 */
export const SEAM_PLUMBING = new Set([
  "dispatch.ts",
  // #1975 — the reviewer-isolation wrapper: it wraps the caller's `dispatch` to relocate a
  // reviewer spec's cwd and release the throwaway tree, so it adds no site.
  "spawn-reviewer-isolation.ts",
  // #2019 — the operator-config guard: it takes an opaque `runChild` callback and calls it once, so
  // it adds no site and its census stays 0.
  "spawn-operator-config.ts",
  // #1024 — enterCycle binds the default dispatch to the cycle's AbortSignal; it forwards each
  // caller's spec (and cwd) unchanged.
  "work-driver-cycle-entry.ts",
  "work-driver-issue-images.ts",
  // issue-spec.ts wires the spec check's dispatch to spawnSpecialist; the spec, cwd included, is
  // built by issue-spec-check.ts, declared above.
  "issue-spec.ts",
  "work-driver-resume.ts",
  // #1789 — runSingleDispatch moved here and still DEFINES the seam.
  "work-driver-merged.ts",
  "work-driver-dispatch-seam.ts",
  // The repair round's production wiring: it DEFINES the dep's `dispatch` as a thin forward to
  // `spawnSpecialist`; the spec, cwd included, is built by `oracle-repair-dispatch.ts`.
  "oracle-repair-wiring.ts",
  // #2676 — the direct attempt's production wiring, the same shape: the spec, cwd included, is
  // built by `lean-direct-step.ts`.
  "lean-direct-handler.ts",
  // #1634 fix round — the per-workstream pass (and the `loopFn` seam call) moved to
  // work-driver-adversarial-fanout-run.ts, where the adversarial cwd section pins the cwd.
  "work-driver-adversarial-fanout.ts",
  "work-driver-adversarial-fanout-run.ts",
]);

/**
 * Call sites of {@link SEAM} in one file, with the file's own seam DEFINITIONS subtracted (an
 * `export function dispatchCore` is the seam, not a dispatch site).
 */
export function countCallSites(raw: string): number {
  let n = 0;
  for (const line of raw.split("\n")) {
    if (/^\s*\*/.test(line)) continue; // block-comment line
    if (SEAM.test(line)) n += 1;
  }
  const defs =
    raw.match(/^export (?:async )?function (?:dispatchCore|spawnSpecialist)\(/gm)?.length ?? 0;
  return Math.max(0, n - defs);
}

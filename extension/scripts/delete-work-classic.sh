#!/usr/bin/env bash
# delete-work-classic — the scripted deletion of the classic work driver (#2950).
#
# The deletion is too large to review as a hand list, so the file list lives here
# and is reviewed as this script plus its output. A path is listed only when
# nothing that remains imports it: the closure was computed from the import graph
# (start from the classic entry points, keep everything a retained module imports,
# iterate to a fixpoint) and `tsc` is the proof. Anything a retained module
# imports is retained and never appears here.
set -eu
cd "$(dirname "$0")/.."

# Already deleted in the first pass (verb, flags, exit codes, docs and the
# supervisor-tier classic arms); listed here so the reviewed set stays whole —
# git rm exits non-zero on an already-deleted path, so each group is removed
# through rm_file, which skips paths git no longer tracks.
rm_file() {
  local existing=()
  local f
  for f in "$@"; do
    if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then existing+=("$f"); fi
  done
  if [ "${#existing[@]}" -gt 0 ]; then git rm -q "${existing[@]}"; fi
}

rm_file \
  src/headless/classic-run.ts \
  src/headless/work-classic-verb.ts \
  src/headless/run.ts \
  smoke-tests/lib/host-park-harness.ts \
  smoke-tests/lib/headless-s5-harness.ts \
  smoke-tests/test-headless-run.ts \
  smoke-tests/test-headless-exit-codes.ts \
  smoke-tests/test-headless-interrupt-s4.ts \
  smoke-tests/test-headless-interrupt-reason.ts \
  smoke-tests/test-headless-interrupt-explore.ts \
  smoke-tests/test-headless-signal-threading.ts \
  smoke-tests/test-host-park-signal.ts \
  smoke-tests/test-repeat-park-guard.ts \
  smoke-tests/test-work-driver-judge-seam.ts \
  smoke-tests/test-work-driver-adversarial-bound-realspawn-live.ts \
  smoke-tests/test-headless-lean-restart-docs.ts

# M1 — the queue, its entry point, the grouping pass, the path-claim registry
# and the multi-cycle index (inventory ruling 1: DROPPED; lean takes one issue
# and has no queue, claims or grouping). Retained users were ported first:
# resource-budget inlines its own parallel-groups budget, the classic-only
# releaseClaim callers and the plan-time claim check are deleted with the
# classic legs that called them, and the /work readers of the queue summary
# and cycle index were rewritten onto lean state.
rm_file \
  src/work-entry.ts \
  src/work-entry-ordering.ts \
  src/work-entry-queue.ts \
  src/work-queue.ts \
  src/work-queue-deps.ts \
  src/work-queue-outcome.ts \
  src/work-queue-overlap.ts \
  src/work-queue-render.ts \
  src/work-queue-scheduler.ts \
  src/work-queue-single-entry.ts \
  src/work-queue-summary.ts \
  src/work-queue-types.ts \
  src/work-queue-waitlist.ts \
  src/work-queue-worker.ts \
  src/work-driver-grouping.ts \
  src/work-driver-path-claims.ts \
  src/work-driver-path-claims-file.ts \
  src/work-driver-path-claims-gate.ts \
  src/work-driver-path-claims-lock.ts \
  src/work-driver-path-claims-lock-sweep.ts \
  src/work-driver-path-claims-siblings.ts \
  src/work-driver-path-claims-staleness.ts \
  src/work-status-index.ts

# M-B — the command-criteria tier of the classic develop gate (inventory
# ruling 3, with the continue-pr family): the module mirrors the lean tier for
# a gate whose only entry is the classic driver, and its reader is
# `PI_ENSEMBLE_VERIFY_COMMAND_CRITERIA`, read nowhere else. Lean runs the same
# criteria through `lean/verify-commands.ts`; this mirror and its inputs/config
# rows go with the gate it served. The classic-only continue-pr SUITE (seven
# files) goes with it: every assertion in them is about the deleted driver's
# legs. The six `src/work-driver-continue-pr-*.ts` MODULES stay — the classic
# driver graph still imports them, and a file is deleted only when nothing that
# remains imports it; the PR lists each with the importer that keeps it.
rm_file \
  src/work-driver-verify-develop-command-criteria.ts \
  smoke-tests/test-work-driver-continue-pr-branch-realgit.ts \
  smoke-tests/test-work-driver-continue-pr-commit-realgit.ts \
  smoke-tests/test-work-driver-continue-pr-gates-base.ts \
  smoke-tests/test-work-driver-continue-pr-guard-realgit.ts \
  smoke-tests/test-work-driver-continue-pr-head-moved.ts \
  smoke-tests/test-work-driver-continue-pr-lookup.ts \
  smoke-tests/test-work-driver-continue-pr-merge-skips-realgit.ts \
  smoke-tests/test-work-driver-verify-command-criteria-classic.ts \
  smoke-tests/test-work-driver-verify-criteria-env-scrub-classic.ts \
  smoke-tests/lib/verify-develop-criteria-harness.ts \
  smoke-tests/lib/verify-develop-criteria-fixture.ts

# M-C — the review-cap timer tool. `check_review_cap` bounded the classic
# `/work` Step 7 fix loop by per-key wall clock; the driver it served is
# deleted, and the lean engine enforces its own budgets in the driver
# (`lean/engine.ts`), so no remaining code calls the tool or its reader.
# `PI_ENSEMBLE_REVIEW_CAP_MS`, `reviewCapMs` and the tool's roster rows go
# with it; the driver-side `PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS` and
# `reviewCapStartedAt` (read by the lean-adjacent cap checks and the widget)
# stay. The `agents.json` grant is left stale deliberately: the file is a gate
# file and is not touched in this cycle.
rm_file \
  src/review-cap.ts \
  smoke-tests/test-review-cap.ts

# M-A — the path-claims fixture rig: its loader imports the deleted
# `work-driver-path-claims.ts` and has no consumer, and its generator writes
# only files this rig holds. The four `claimant-1421-*.json` classic STATE
# fixtures stay: the legacy-record refusal suite reads them as the upgrade
# leftover a lean run must refuse.
rm_file \
  smoke-tests/fixtures/work-state/loader.ts \
  scripts/gen-claims-fixtures.ts \
  smoke-tests/fixtures/work-state/path-claims/dead-pid-grouped.json \
  smoke-tests/fixtures/work-state/path-claims/dead-pid-with-matching-state-file.json \
  smoke-tests/fixtures/work-state/path-claims/dead-pid.json \
  smoke-tests/fixtures/work-state/path-claims/live-pid-terminal-state-file.json \
  smoke-tests/fixtures/work-state/path-claims/live-pid.json \
  smoke-tests/fixtures/work-state/path-claims/observed-1421-1427.json

# M1 ports that keep a retained importer (renamed, not deleted):
#   src/work-status-park-action.ts   (from work-queue-cap.ts) — humanActionFor,
#     the cycle-side park advice, read by /work-status and the handoff surfaces;
#   src/work-status-park-reason.ts   (from work-queue-park-reason.ts) — parkReason;
#   src/work-status-parks.ts         (from work-queue-parks.ts) — the deferred-creation attribution;
#   src/work-status-cross-group-action.ts (from work-queue-parks-claims.ts) — crossGroupAction;
#   src/repo-root.ts — resolveRepoRoot, moved out of the deleted work-entry.ts.

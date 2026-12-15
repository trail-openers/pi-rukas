#!/usr/bin/env bash
# Issue #2787 (lines) / #1017 #1043 #1069 — the offline-suite environment the
# loop exports before any test runs.
#
# Split out of `verify-loop.sh` along the AGENTS.md §12 500-line cap, the way the
# git-isolation block moved to `verify-git-env.sh`. Sourced from the same place in
# the loop — after the forge gate's hard name checks and before the watchdog, pool
# and reporter halves are loaded — because the ordering is the behaviour: whatever
# is exported here is what a test child sees by the time the pool starts it.
#
# Sourced, never executed: no `set -u` here (verify-loop.sh sets it), and no
# function is defined, so there is no hard name check to pair with the source line.

# #1017 — forbid live spawns in every offline test. Any offline test that
# reaches the real spawn path (spawnSpecialist) fails loudly in ~5s with the
# FORBID_LIVE_SPAWN error naming the role and the injection point, instead of
# silently burning real model tokens and stalling the suite. Live tests
# (*-live.ts) are skipped before this matters, and a test that needs a (fake)
# child sets PI_ENSEMBLE_ALLOW_LIVE_SPAWN=1 locally. The canary
# (test-verify-loop.ts case 8 + fixture-spawn-env.ts) proves this export
# reaches the child env.
export PI_ENSEMBLE_FORBID_LIVE_SPAWN=1

# #1043 — the /plan investigation cache lives under the git common dir, which a
# worktree resolves to the main clone's .git. An offline test that never installs
# a git-state stub must not write into the real clone's pi-plan-cache, so the
# real lookup is off here. A test that wants the cache installs a stub
# (newPlanCache) — the explicit enable; the canary in test-plan-investigation-cache.ts
# proves this export disables the real lookup.
export PI_ENSEMBLE_PLAN_CACHE=0

# The work-order line on a created PR/MR is keyed on TEHAS_WORK_ORDER, and a
# factory container exports exactly that variable for the PRs it opens. Left
# ambient it would change every exact-body assertion in the suite depending on
# where the suite runs, so the offline child never sees it. A test that wants
# the line pins the variable itself (test-work-order-pr-line.ts).
unset TEHAS_WORK_ORDER

# #1069 — the per-clone review ledger lives under the git common dir, and a
# worktree's common dir resolves to the main clone's .git. Every test that
# calls a ledger writer seam (runLensReview / runAdversarialLoop /
# appendLedgerEntry / writeLensLedgerEntry / writeAdversarialLedgerEntry /
# finishLensReview) must self-isolate via ONE of:
#   - an explicit `PI_ENSEMBLE_REVIEW_LEDGER_FILE=<abs-temp>` set at the top
#     of the test file (honouring an already-set value, e.g. an operator's),
#   - a temp git repo as the write cwd (the writer keys its file on the
#     common dir of the CWD it is given, so the write lands in the temp dir),
#   - a mocked `appendLedgerEntry` (the file mocks the seam before importing
#     the lens modules, so the real writer never runs).
# `test-ledger-isolation.ts` enforces this statically: it scans every
# `smoke-tests/test-*.ts` and fails naming any file that calls a seam without
# an isolation marker. The gate does NOT export the override globally — the
# ledger tests (test-review-ledger*.ts, test-review-ledger-973.ts) use temp
# repos and their writer must write to the temp repo's git dir, not a shared
# env-var path.

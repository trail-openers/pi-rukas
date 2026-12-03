#!/usr/bin/env bash
# Issue #2787 — how wide the verify pool runs.
#
# `verify-pool.sh` asks this half for a number at collection time and never computes
# one itself. Split out along the AGENTS.md §12 line cap, the way the timing record
# was split from the timing report: the width question (host sizing plus the two
# clamps) is self-contained, shares exactly one variable with the pool
# (`VERIFY_TEST_JOBS`) and no state, so it can be read, stubbed and deleted on its
# own. `verify-pool.sh` hard-name-checks every function below, so a half that failed
# to load stops the run instead of surfacing as command-not-found after every test.
#
# `host_cgroup_quota` is sourced from lib/verify-cgroup.sh with the same hard check
# the pool used to give it: a container limited to 2 CPUs on an 8-core host still
# reports 8 from getconf, and the quota is the only thing that lowers the width.

. "$(dirname "${BASH_SOURCE[0]}")/verify-cgroup.sh"
if [ "$(type -t host_cgroup_quota)" != function ]; then
  echo "error: verify-loop: lib/verify-cgroup.sh did not define host_cgroup_quota — the pool cannot see its CPU quota; refusing to run" >&2
  exit 2
fi

# host_job_count — the pool width a host can actually use:
# max(2, min(VERIFY_TEST_JOBS_MAX, cpus - 2)) — two CPUs stay for the interactive session
# and the pool itself; host_job_count applies that ceiling before pool_collect's clamps.
#
# `getconf _NPROCESSORS_ONLN` rather than `nproc`: nproc is GNU coreutils, and `getconf`
# is POSIX, so the same call works on macOS and Linux CI images alike. On a host without
# it the lookup fails and the answer is the narrow default — sizing UP off an unknown
# host is the wrong direction to guess.
#
# A function rather than an inline substitution at the call site, so the tests can put
# a stub `getconf` earlier on PATH and pin the formula across a sweep of CPU counts
# (plus the no-working-getconf fallback) without owning a machine of each kind.
host_job_count() {
  local cpus quota
  # No `|| cpus=""`: a getconf that exits non-zero prints its error to stderr
  # (discarded) and nothing to stdout, so `$cpus` is already the empty string the `''`
  # arm below handles — and a non-zero exit that DID print a count is a count.
  cpus="$(getconf _NPROCESSORS_ONLN 2>/dev/null)"
  # `case` rather than `[[ =~ ]]`, and the arithmetic stays inside it: an unquoted,
  # unvalidated `$cpus` in an arithmetic test is the shape that accepts junk, and a BSD
  # getconf can print something that is not a bare count. `0[0-9]*` is the shape the digit
  # run alone does not catch: bash reads a leading zero as OCTAL, so a getconf that printed
  # `08` is string-valid but kills `$(( ))` before $width is set, leaving run_pool an empty
  # ceiling. Guard and arithmetic must agree on what a decimal count is.
  quota="$(host_cgroup_quota)"
  local width
  case "$cpus" in
    '' | *[!0-9]* | 0[0-9]*)
      # One stderr note, then the narrow default: sizing down silently is the wrong
      # shape — an operator who asked for host sizing is entitled to know the host did not
      # answer, which is what every shape reaching this arm failed to do.
      echo "warn: verify-loop: could not read CPU count; pool at 2" >&2
      width=2
      ;;
    *)
      # The junk arm above has already rejected every shape but a leading-zero-free
      # decimal run, so this arm is max(2, min(VERIFY_TEST_JOBS_MAX, cpus - 2)).
      width=$((cpus - 2))
      if [ -n "$quota" ] && [ "$quota" -lt "$cpus" ]; then width=$((quota - 2)); fi
      if [ "$width" -gt "$VERIFY_TEST_JOBS_MAX" ]; then width="$VERIFY_TEST_JOBS_MAX"; fi
      [ "$width" -lt 2 ] && width=2
      ;;
  esac
  # The width is echoed to stdout — this function's answer, and nothing else reads
  # it — and ALSO traced to stderr under a name the caller cannot produce by accident.
  # Stderr is where the test observes it: stdout is captured by the command substitution
  # in `apply_host_jobs` and never reaches the caller's terminal. The trace is what lets
  # `test-verify-loop-jobs-from-host.ts` assert the width the host sizing produced rather
  # than infer it from the peak overlap, which is only ever a lower bound on the ceiling.
  # The `verify-loop.sh:` segment names the pool's own script, matching the `verify-loop:`
  # prefix every other line here carries.
  echo "note: verify-loop.sh: host_job_count: $width (cpus='${cpus}') quota=${quota}" >&2
  echo "$width"
}

# apply_host_jobs — the `--jobs-from-host` decision, kept separate from
# host_job_count so each half is testable on its own: this function answers
# "should the host be consulted at all?", that one answers "what width?".
#
# An explicitly set PI_ENSEMBLE_VERIFY_TEST_JOBS always wins, host or no host:
# the operator who named a number outranks a guess about the machine, and the
# flag is there for the case where nobody named one. So the ambient variable is
# tested HERE rather than relying on the parse above having honoured it.
apply_host_jobs() {
  # One `if` rather than two early-return lines: this file is SOURCED, so a
  # caller running under `set -e` would treat a bare `[ … ] || return 0` whose
  # test fails as the statement of record. `return 0` at the end keeps the
  # function's status 0 on every path whichever way the caller's shell is set.
  if [ "${VERIFY_JOBS_FROM_HOST:-0}" = "1" ]; then
    # An ambient setting wins; only an UNSET variable lets the host decide.
    # Deliberately not "unset or unparseable": the parse above already warned
    # about junk and fell back to 2, and a caller who set the variable at all
    # said "I want to choose the width, not the machine".
    if [ -z "${PI_ENSEMBLE_VERIFY_TEST_JOBS:-}" ]; then
      VERIFY_TEST_JOBS="$(host_job_count)"
    fi
  fi
  return 0
}

# clamp_pool_width <collected-test-count> — the last writer to VERIFY_TEST_JOBS, and
# the only one allowed to warn about a width the pool will not run. Both clamps are
# here because their ORDER is the contract: host sizing first (it may raise the
# number), then the test-count clamp, then the ceiling. Applied at collection rather
# than at the parse, because a host-derived width applied before the collection count
# is known would be silently overwritten for a small collection, and a clamp applied
# after the warnings would name a number the pool no longer runs.
#
# The empty-collection case is deliberately quiet: that is the all-live-files case
# verify-loop.sh reports through its own `no tests ran` exit 3, and warning about
# "2 jobs for 0 tests" there would only contradict that message.
clamp_pool_width() {
  local collected="${1:-0}"
  apply_host_jobs
  if [ "$collected" -ne 0 ] && [ "$collected" -lt "$VERIFY_TEST_JOBS" ]; then
    echo "warn: verify-loop: PI_ENSEMBLE_VERIFY_TEST_JOBS=${VERIFY_TEST_JOBS} clamped to ${collected} (the number of tests)" >&2
    VERIFY_TEST_JOBS="$collected"
  fi
  if [ "$VERIFY_TEST_JOBS" -gt "$VERIFY_TEST_JOBS_MAX" ]; then
    echo "warn: verify-loop: PI_ENSEMBLE_VERIFY_TEST_JOBS=${VERIFY_TEST_JOBS} clamped to $VERIFY_TEST_JOBS_MAX" >&2
    VERIFY_TEST_JOBS="$VERIFY_TEST_JOBS_MAX"
  fi
  return 0
}

# pool_run <run-dir> <test> ... — collect the tests, arm the interrupt handler, and
# drain the pool. Grouped in one function because the three are one transaction and
# were a silent hazard when they sat inline in the loop: `run_pool` must be reached
# only after `pool_collect` has populated the job arrays and AFTER the INT/TERM traps
# are installed, and an edit that reordered them would let a Ctrl-C during the drain
# skip `interrupt_now` — a killed job whose tree was never reaped, reported as a
# timeout. The loop calls this once and then replays the jobs in argument order.
pool_run() {
  local run_dir="$1"
  shift
  pool_collect "$run_dir" -- "$@"
  trap 'interrupt_now 130' INT
  trap 'interrupt_now 143' TERM
  run_pool "$VERIFY_TEST_JOBS"
}

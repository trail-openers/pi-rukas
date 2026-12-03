#!/usr/bin/env bash
# Issue #2787 — the per-job violation record of the forge-isolation gate: the three
# functions that say where a job's calls were written, read them back, and report
# whether a job has a record at all.
#
# Why this half is its own file: the half that ARMS the boundary
# (`verify-forge-isolation.sh`) sits at the AGENTS.md §12 500-line cap, and this
# half is the part that JUDGES what the armed boundary recorded — a different
# concern with its own contract (one log per job, and an absent record that must
# never read as a zero). Same shape #2449 took when the timing ceiling came out of
# verify-timing.sh: the clocks and the ratchet over them are not one concern.
#
# Sourced by verify-forge-isolation.sh, which defines `_forge_log_dir` and
# `FORGE_JOB_LOG_PREFIX` before the first call, and reached through those names —
# the recorder answers about the run the arming half set up. Sourced, never
# executed: no `set -u` here (verify-loop.sh sets it), and every name is defined
# before use in the sourcing order.

# Where job <idx>'s violation log lives, echoed as a path. Written by the CHILD's
# own shim and read by `record_forge_calls` after the job finishes.
#
# Why a log per job rather than one per run: with a single shared log the bytes
# belong to the run, not to the test. The recorder used to read one file and
# truncate it after each replay, so the first job the replay reached was charged
# every byte the whole pool had written and the job whose slot happened to drain
# next reported nothing. On CI that read as four shards each failing on their FIRST
# test with a byte count that test never produced — the names were meaningless and a
# real offender elsewhere in the shard stayed hidden behind them. One file per job
# index makes a count belong to the job that wrote it, however many jobs ran at once.
#
# The path is a NAME, not a side effect: `verify-pool.sh` stores it in JOB_VLOG[i]
# when the job is collected and exports it for the duration of that one child. A job
# that never called the shim writes nothing, and `forge_violations_for` reads the
# absent file as "no record" — which the replay treats as unattributable, never as a
# pass.
forge_job_log_path() {
  local idx="$1"
  if [ -z "${_forge_log_dir:-}" ] || [ -z "$idx" ]; then return 1; fi
  printf '%s/%s.%s.violations' "$_forge_log_dir" "$FORGE_JOB_LOG_PREFIX" "$idx"
}

# The violation record for one finished test. Called from verify-loop.sh's replay loop
# after each job, with the job's OWN violation log as $1 (what the exported
# FORGE_VIOLATION_LOG pointed that child at) and the capture directory as $2 — the
# same 0700 per-run directory every other per-job artefact lives in, so the whole
# run's temp state is still removed as one unit and no second cleanup path has to be
# trusted to run.
#
# Side effects only, and both are the ones the gate needs: the byte count the test
# appended is written to $2/<idx>.forgecalls, and the job's log is removed so a
# reused index can never inherit another job's bytes. There is no shared log left to
# reset — truncating one log after a replay is exactly what charged the first job of
# a shard for the whole shard's calls, which is the failure mode this half exists to
# remove.
record_forge_calls() {
  local idx="$1" run_dir="$2" log="$3" size=0
  if [ -z "$run_dir" ] || [ -z "$idx" ]; then return 0; fi
  # No log path at all is not an answer about the forge — it means the recorder was
  # never told where this job wrote. Keep the record ABSENT so the replay reports it
  # as unattributable rather than passing the job with a fabricated zero.
  # `$_forge_shared_log` is the mutant seam: unset in the shipped gate, it names one
  # file for the whole run in the canary's shared-log mutant, so the pre-fix shape is
  # restored by a single assignment rather than by rewriting this function — and the
  # attribution case can be observed failing on it. The file must SURVIVE the count:
  # the whole defect is that a shared log is read once and the rest of the run's jobs
  # then see nothing, so the per-job clear below is skipped for it as the shipped
  # code skipped its truncation for the next job.
  #
  # `$_forge_forces_shared` is the second half of the same canary mutant: the shipped
  # recorder counts only the log it was handed, so pointing the CHILDREN at one shared
  # file is not enough — the parent would still count each job's own (empty) name and
  # the pre-fix shape would go unobserved. The mutant sets both, and the pre-fix
  # charge-the-whole-shard-to-whichever-slot-drained-first behaviour is what the
  # attribution case then has to be able to fail on.
  if [ -n "${_forge_forces_shared:-}" ]; then log="$_forge_shared_log"; fi
  if [ -n "${_forge_shared_log:-}" ]; then
    size=0
    if [ -f "$_forge_shared_log" ]; then
      size=$(wc -c <"$_forge_shared_log" 2>/dev/null)
    fi
    case "$size" in ''|*[!0-9]*) size=0 ;; esac
    if ! : >"$run_dir/$idx.forgecalls" 2>/dev/null; then return 0; fi
    printf '%s\n' "$size" >"$run_dir/$idx.forgecalls" 2>/dev/null || return 0
    return 0
  fi
  if [ -z "$log" ]; then return 0; fi
  if [ -f "$log" ]; then
    size=$(wc -c <"$log" 2>/dev/null)
  fi
  case "$size" in ''|*[!0-9]*) size=0 ;; esac
  if ! : >"$run_dir/$idx.forgecalls" 2>/dev/null; then return 0; fi
  printf '%s\n' "$size" >"$run_dir/$idx.forgecalls" 2>/dev/null || return 0
  # The job's own log is removed so a reused index can never inherit another job's
  # bytes — unless the caller named the log directory outright. `FORGE_JOB_LOG_DIR`
  # exists for the one reader that runs AFTER the loop's EXIT trap has taken the run
  # dir (and with it every `.forgecalls` record) away: the attribution canary. That
  # caller cannot read the record the loop made, so it re-reads the source log by
  # job index, and a recorder that deleted it left it nothing but empty files — which
  # reads as "this job called nothing", the exact silent pass this half removes.
  [ -n "${FORGE_JOB_LOG_DIR:-}" ] || rm -f "$log" 2>/dev/null || true
  return 0
}

# Does this test have a violation record? Echoes the recorded count when the file
# exists (a zero is a real answer and must be distinguishable from "no record"), and
# returns non-zero when there is none. The caller must not collapse the two: a lost
# record is the unattributable shape, and a gate that reads it as zero is a gate
# that passes the very call this exists to catch.
forge_violations_for() {
  local idx="$1" run_dir="$2" f
  [ -n "$run_dir" ] || return 1
  f="$run_dir/$idx.forgecalls"
  [ -f "$f" ] || return 1
  head -n 1 "$f" 2>/dev/null
}

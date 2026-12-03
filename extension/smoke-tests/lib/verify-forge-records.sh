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
  # The pool calls this through a command substitution, so anything the function
  # sets is lost when it returns. The mutant rig exploits exactly that: it makes
  # the name a single shared one, and the parent's recorder has to reach the same
  # file. So the recorder below does NOT rely on a variable this function sets —
  # it re-derives the name from the run's own prefix and log directory.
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
  #
  # The first lines of the log are kept beside the count (#2787). A count alone
  # failed a test with no way to say WHAT it reached: `✗ FORGE-CALL <test> — logged
  # N forge call(s)` told a reader that a byte count belonged to this job and
  # nothing else, and the verbs sit in a per-job log the loop removes with the rest
  # of the run dir. The lines are the shim's own record — cli name and first
  # argument — never the arguments after it, which is where a body would sit.
  # The mutant branch. `_forge_forces_shared` is set by the canary's shared-log
  # mutant on a line of the record half that runs at SOURCE time — in the PARENT,
  # not inside the pool's command substitution — so by the time this runs the flag
  # is visible and the shared name is re-derived from the run's own prefix and
  # directory. Re-deriving rather than reading a variable the naming function set
  # is the whole trick: that function is called in a subshell, so anything it set
  # would be gone by now, and the pre-fix shape would go unobserved.
  if [ -n "${_forge_forces_shared:-}" ]; then
    log="${FORGE_JOB_LOG_DIR_RESOLVED:-$_forge_log_dir}/${FORGE_JOB_LOG_PREFIX}.shared.violations"
  fi
  if [ -n "${_forge_forces_shared:-}" ]; then
    size=0
    if [ -f "$log" ]; then
      size=$(wc -c <"$log" 2>/dev/null)
    fi
    case "$size" in ''|*[!0-9]*) size=0 ;; esac
    if ! : >"$run_dir/$idx.forgecalls" 2>/dev/null; then return 0; fi
    printf '%s\n' "$size" >"$run_dir/$idx.forgecalls" 2>/dev/null || return 0
    _forge_keep_lines "$log" "$run_dir" "$idx"
    # The shared log is NOT removed here. That is the defect being reproduced: the
    # pre-fix recorder read one log and the rest of the run's jobs then saw nothing,
    # so a mutant that cleaned up after itself would not reproduce the shape.
    return 0
  fi
  if [ -z "$log" ]; then return 0; fi
  if [ -f "$log" ]; then
    size=$(wc -c <"$log" 2>/dev/null)
  fi
  case "$size" in ''|*[!0-9]*) size=0 ;; esac
  if ! : >"$run_dir/$idx.forgecalls" 2>/dev/null; then return 0; fi
  printf '%s\n' "$size" >"$run_dir/$idx.forgecalls" 2>/dev/null || return 0
  # Read BEFORE the removal below: once the job's log is gone these are the only
  # bytes that say what the job reached.
  _forge_keep_lines "$log" "$run_dir" "$idx"
  # The job's own log is removed so a reused index can never inherit another job's
  # bytes — unless the caller named the log directory outright. The isolation half
  # records that choice in `FORGE_JOB_LOG_DIR_KEPT` when the run was given
  # `--job-log-dir <path>` on argv, and it is the half's own derived value, never
  # an inherited one: the caller that runs AFTER the loop's EXIT trap has taken the
  # run dir (and with it every `.forgecalls` record) away is the attribution
  # canary, which cannot read the record the loop made, so it re-reads the source
  # log by job index — and a recorder that deleted it left it nothing but empty
  # files, which reads as "this job called nothing", the exact silent pass this
  # half removes. The same reasoning covers a run that was asked to hold a job open
  # on its caller (`FORGE_JOB_KEEPS_LOG`, from `VERIFY_FORGE_CALLER_SYNC`): a job
  # that waited on the caller is a job somebody is observing, and the observer reads
  # the log the child wrote.
  [ -n "${FORGE_JOB_LOG_DIR_KEPT:-}" ] || [ -n "${FORGE_JOB_KEEPS_LOG:-}" ] || rm -f "$log" 2>/dev/null || true
  return 0
}

# Keep the first few `FORGE-CALL` lines of a job's log as the run's own, so the
# failure line can name the CLI and the verb rather than a byte count alone.
#
# FIRST DISTINCT lines, not first lines: a test that retried one call 40 times
# would otherwise spend the whole budget repeating itself, while four distinct
# verbs is the answer a reader wants. `sort -u` also puts the record in a stable
# order, so the same failure prints the same three lines twice.
#
# Best-effort by construction: the count above is the verdict, and a record that
# could not be written changes nothing about it. The file is `$run_dir/<idx>.forgecalls.lines`,
# beside the count, removed with the run dir as one unit.
_forge_keep_lines() {
  local log="$1" run_dir="$2" idx="$3"
  [ -n "$log" ] && [ -n "$run_dir" ] && [ -n "$idx" ] || return 0
  [ -f "$log" ] || return 0
  head -n 200 "$log" 2>/dev/null | sort -u | head -n 3 >"$run_dir/$idx.forgecalls.lines" 2>/dev/null
  return 0
}

# The kept lines of one finished test, echoed for the failure line. Returns non-zero
# when there are none, which is the shape the caller reports as "named nothing"
# rather than as a pass: an empty answer here never means the job called nothing —
# the count, not this file, is the verdict.
forge_violation_lines_for() {
  local idx="$1" run_dir="$2" f
  [ -n "$run_dir" ] || return 1
  f="$run_dir/$idx.forgecalls.lines"
  [ -s "$f" ] || return 1
  cat "$f" 2>/dev/null
}

# The first few distinct `FORGE-CALL` lines of a log, joined with `|`, echoed
# straight from the log path. `forge_job_verdict` reads this while the log still
# exists — the record file it also writes is per-name, and under the shared-log
# canary mutant the shipped per-index names are exactly what the mutant does NOT
# produce, so a report that could only be built from the record would go silent on
# the shape it exists to catch.
forge_violation_log_lines() {
  local log="${1:-}"
  [ -n "$log" ] && [ -f "$log" ] || return 0
  head -n 200 "$log" 2>/dev/null | sort -u | head -n 3 | tr '\n' '|'
}

# True when this job's record says it reached a forge CLI — a record that EXISTS
# and is not zero. An absent record returns non-zero here and is reported by the
# replay as unattributable, never as a pass; a zero is a real answer that the
# shim saw this job and it called nothing.
forge_violated() {
  local calls
  calls="$(forge_violations_for "$1" "$2")" || return 1
  [ -n "$calls" ] && [ "$calls" != "0" ]
}

# The forge verdict for one finished test, and the lines that make it readable.
#
# Appends the `✗` marker to the job's CAPTURE — so the digest mode, the #827 tail
# echo and extractSpecificAssertion all surface it exactly as they surface a
# failing assertion — and prints nothing to stdout, because a passing test's
# capture is printed whole and a forge line in it must travel with the failure.
#
# The exit code is the replay's: 1 when the record shows a call (whatever the test
# itself exited with — a forge read wrapped in try/catch is honest test code and
# returns 0), and 0 otherwise. That is the rule the whole half exists for: the
# verdict is the RECORD's, never the shim's exit code, which the test is free to
# swallow.
forge_job_verdict() {
  local idx="$1" run_dir="$2" log="$3" cap="$4" t="$5" test_rc="${6:-0}"
  # Read the named calls BEFORE recording: the recorder removes the job's log as it
  # counts, and under the shared-log canary mutant that removal happens on the FIRST
  # job's behalf — so a verdict that read the log afterwards would print nothing for
  # the bystander, which is exactly the mutant this case has to show failing.
  local lines
  lines="$(forge_violation_log_lines "$log")"
  record_forge_calls "$idx" "$run_dir" "$log"
  # `return 0` here would be read by the replay as THIS TEST's exit code, and a test
  # that failed on its own assertion would be reported as passing with its output
  # echoed and no `FAILED:` marker: the clean path has to hand back the code the
  # caller brought in, not a fresh zero. Hence `return "$test_rc"` and never `|| return 0`.
  forge_violated "$idx" "$run_dir" || return "$test_rc"
  {
    printf '✗ FORGE-CALL: %s reached a real forge CLI through the offline suite'"'"'s refusing shim\n' "$t"
    # The count is BYTES — what the shim appended, not how many calls it was — so
    # the named calls print beside them. Byte-count-alone is the shape that made a
    # shard fail on a number its first test never earned, with nothing to read.
    # The lines are read from the job's OWN log argument, not from the kept record:
    # under the shared-log canary mutant the record files are per-name artifacts of
    # the shipped shape, and a report that could only be written from them would
    # print nothing for the very mutant the gate is supposed to catch.
    printf '  %s byte(s) recorded; named calls: %s\n' \
      "$(forge_violations_for "$idx" "$run_dir")" \
      "$lines"
  } >>"$cap" 2>/dev/null
  return 1
}

# The failure line for a job whose record shows a forge call, on the LOOP's own
# stream rather than only in the capture. A test that swallows the shim's stderr
# can drop its own line; this one is what tells a reader WHY an otherwise-green-
# looking test failed, and it names the CLI and the verb because "4182 bytes" is
# not an answer anyone can act on.
forge_violation_report() {
  local idx="$1" run_dir="$2" t="$3" log="${4:-}" lines
  lines="$(forge_violation_log_lines "$log")"
  [ -n "$lines" ] || lines="$(forge_violation_lines_for "$idx" "$run_dir" | tr '\n' '|')"
  echo "✗ FORGE-CALL $t — the offline suite's refusing shim logged $(forge_violations_for "$idx" "$run_dir") byte(s) (see smoke-tests/lib/verify-forge-isolation.sh)"
  if [ -n "$lines" ]; then
    # The record is ONE line per call; the kept fallback is joined with `|`. Either
    # way the reader sees the CLI and the verb rather than a bare byte count.
    printf '%s\n' "$lines" | tr '|' '\n' | while IFS= read -r _fl; do
      [ -n "$_fl" ] && echo "  $_fl"
    done
  else
    # Absent is not zero, and here it is not silence either: the count decided the
    # failure and the record could not say what it was about.
    echo "  (the job's log named no call — the byte count is recorded, what it reached is not)"
  fi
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

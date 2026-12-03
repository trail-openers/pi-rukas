#!/usr/bin/env bash
# Issue #803 — run-all offline smoke-test loop.
#
# Shared implementation of the smoke-test loop carried in three places
# (`.pi/verify-cmd`, `.github/workflows/ci.yml`, AGENTS.md §1). The old shape
# `bun "$t" >/dev/null || { echo "FAILED: $t"; bun "$t"; exit 1; }` exited on
# the FIRST failure, so every later-sorted test was silently skipped — and
# double-ran the failing one. This runs EVERY test exactly once, prints a
# `FAILED: <file>` marker plus the test's own output for each failure (the
# marker contract pinned by test-exec-error-attribution.ts), and ends with a
# single summary marker:
#
#   FAILED: <n> test(s) — <name1>, <name2>, ...
#
# The summary is the last `^FAILED: .+$` line in the stream, so the
# driver's tail-anchored truncation (extractAttributedTail) keeps it. The
# name list is capped so the whole line fits 800 chars — the smallest maxLen
# any extractAttributedTail call site uses — emitting as many names as fit
# plus `…and <m> more` for the rest.
#
# #827 (echo of failing `✗` lines after the summary): why this exists and why
# the 3×200 bound is sized the way it is is commented at the echo loop below.
#
# Shared digest-filter contract (the enforced, pinned part, #1028): the only
# shared, pinned contract is the ✗ line-start anchor — the --digest branch
# anchors only on `✗ ` (with the indented detail lines that follow a kept ✗),
# while the #827 tail keeps ✗-containing lines via `grep -F "✗"` (so a line
# containing ✗ anywhere, not only at line start, is kept there).
# Everything else is implementation-local: ci-log-digest.sh additionally keeps
# ##[error] / error: / FAILED: marker lines (not part of the shared contract),
# and indented-detail attribution is deliberately NOT part of the shared
# contract and allowed to differ: the #827 tail is bounded (first 3 ✗ lines
# per test, 200 chars each) for the 800-char extractAttributedTail window,
# the digests are unbounded, and verify-loop.sh's --digest branch attributes
# detail to ✗ markers only while ci-log-digest.sh attributes it to any kept
# anchor. The summary `FAILED: N test(s)` line and the `P:/F:` tally are
# global lines that follow all per-test blocks in the --digest output.
#
# Usage:
#   verify-loop.sh <file> [<file> ...]                  — normal mode
#   verify-loop.sh --digest <file> [<file> ...]         — #1028 digest mode
#   verify-loop.sh --jobs-from-host <file> [...]        — pool width from the host
#
# Normal mode: runs every test once, prints each test's full output plus a
# per-failure `FAILED: <file>` marker and a final summary line.
#
# Digest mode (--digest): prints ONLY the failure detail — per-failure
# markers, each failing test's ✗ lines with their indented detail lines, the
# summary marker, and a pass/fail tally line (P: <pass-count>  F:
# <fail-count>). P counts every non-live test that was not a failure — i.e.
# the passing tests (live tests are skipped and count toward neither P nor
# F). No ✓ lines, no passing tests' output. On all-pass it prints only the
# tally line, `P: <n>  F: 0`.
# The #827 echo of the first 3 ✗ lines (truncated to 200 chars) does NOT
# apply in digest mode — the digest prints EVERY ✗ line and its indented
# detail, because the 3×200 bound was sized for the 800-char
# extractAttributedTail window, not for a full digest.
#
# Exit codes (both modes):
#   0  every test passed
#   1  at least one test failed
#   2  usage error (no file arguments)
#   3  no tests ran (every argument was a skipped *-live.ts file)
#
# Stdout contract (digest mode): on failure, the detail described above; on
# all-pass, exactly one line, `P: <n>  F: 0`, with no ✗ and no `FAILED:`.
#
# Known callers — .github/workflows/ci.yml and .pi/verify-cmd — key on the
# exit code and always pass a non-empty glob. Exit 3 is what stops an empty
# glob from passing vacuously.
#
# The caller expands the glob; the script receives the file list.
# Live tests (suffix -live.ts) are skipped in both modes, matching the legacy
# `case "$t" in *-live.ts) continue;; esac` exclusion.
#
# --- #1365 — bounded job pool (lib/verify-pool.sh).
# Tests run concurrently, at most PI_ENSEMBLE_VERIFY_TEST_JOBS at once
# (${VERIFY_TEST_JOBS:-2}; 1 restores the strictly sequential pre-#1365
# shape). With --jobs-from-host and no ambient setting, the count comes from
# host_job_count — max(2, min(16, cpus − 2)) — instead of
# the shipped default of 2; see that function for why getconf, and why an
# unparseable CPU count sizes down rather than up. CI names its width separately,
# pinned by test-ci-verify-loop-jobs.ts. The count is clamped to the
# number of collected tests and to 16, with a warning naming the clamp — more
# than 16 concurrent `bun` processes compete with each other for CPU and the
# suite gets slower, not faster.
# Every job still runs under the per-test watchdog above. Output is replayed
# in ARGUMENT order after the pool drains, so both modes' output (and the
# digest) are byte-identical to a sequential run regardless of finish order.
# All per-job temp files live in one private per-run directory (0700, under
# TMPDIR) that the EXIT trap removes.

set -u

# Fixed locale for the whole file. Every digit and range test in this script
# and in verify-pool.sh is written `[0-9]`, and bash's `=~` matches that class
# through the C library under the active collation — so under a UTF-8 locale
# `[0-9]` is not ASCII digits alone. Verified on this host under
# `LC_ALL=en_US.UTF-8`: `[[ "٢" =~ ^[0-9]+$ ]]` (an Arabic-Indic digit) MATCHES,
# and under `LC_ALL=C` the same test does not. So the two `^[0-9]+$` gates here
# — the timeout bound and the pool's job count — would have accepted a non-ASCII
# digit and passed it straight into arithmetic. Set here rather than at each
# test because this file is both run directly and sourced by the smoke harness,
# and a script cannot set a variable its caller will not inherit.
export LC_ALL=C

# The tests build throwaway repositories (`git init --bare <tmp>/origin.git`,
# `git config user.email "t@t"`). With GIT_DIR in the environment — git sets
# it for every hook and for `git rebase --exec` — those commands act on the
# CALLER's repository instead of the temp directory: its config gained
# `core.bare = true` and a fake identity, and every worktree stopped working.
# Drop git's repository-locating variables before any test runs.
#
# The set is `GIT_LOCATION_VARS` in src/git-env.ts — the list production uses
# for the same scrub — and the two must move together. `test-verify-loop-git-env.ts`
# fails naming any name the runner lets through, so an addition on one side
# without the other turns the offline gate red rather than leaving a gap that
# only shows as stray commits in somebody's repository.
unset GIT_DIR GIT_WORK_TREE GIT_IMPLICIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR \
  GIT_PREFIX GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE \
  GIT_SHALLOW_FILE GIT_GRAFT_FILE GIT_NO_REPLACE_OBJECTS GIT_REPLACE_REF_BASE

# #1604 — every dispatch arms a slow-notice watch, and the tests assert its
# default thresholds. An operator's exported override (a normal setting) made
# those tests fail on an unmodified main, so drop the family before any test runs.
unset PI_ENSEMBLE_SLOW_NOTICE PI_ENSEMBLE_SLOW_NOTICE_MS PI_ENSEMBLE_SLOW_NOTICE_TURNS \
  PI_ENSEMBLE_SLOW_NOTICE_TOKENS PI_ENSEMBLE_AUTO_STEER

# #1404 — VERIFY_REPORT_FILE is deliberately NOT scrubbed here. It is the path
# the loop itself writes its out-of-band verdict to at the end of the run, so an
# early `unset` in this file would silently produce no report at all — and "no
# report" is the unattributable shape, not a passing one. The scrub a test must
# not see the path is done at the one place a test is started: the `bun run` in
# verify-kill.sh's run_test_with_timeout runs under `env -u VERIFY_REPORT_FILE`,
# which removes the variable from the CHILD's environment and leaves the
# parent's copy intact for the final write. Every test descendant goes through
# that spawn, so nothing a test forks can inherit it either.

# #1145 — the git-isolation half (the isolated `HOME`, `XDG_CONFIG_HOME`,
# `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM` exports, the escape-hatch
# announcement, and the `_git_iso` name the EXIT trap below removes) lives in
# verify-git-env.sh so each file stays under the §12 500-line cap. Sourced here
# — before the #1017/#1043/#1069 export block and before any test runs — because
# the ordering is the behaviour: a fixture's git call reads whatever is exported
# by the time the pool starts it. The full #1145 argument (why HOME alone is the
# wrong fix, why XDG_CONFIG_HOME has to be SET rather than unset, and what the
# escape hatch does not cover) moved to that file with the code.
. "$(dirname "${BASH_SOURCE[0]}")/verify-git-env.sh"

# #2787 — the forge-isolation half, and the per-job violation logs its children
# write. The isolation half allocates its own 0700 dir for the config dirs and the
# shims; the logs go in this run's capture directory, so RUN_DIR is allocated here,
# before either half is sourced, and handed down as an argument.
RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/verify-loop.XXXXXX")" || exit 2
chmod 700 "$RUN_DIR" 2>/dev/null || true

# The cleanup half: `_extra_cleanup`, which the EXIT trap and the interrupt path
# both reach. Sourced before either is wired, because `trap` only records a name
# and the #1365 name check below has to see a real function.
. "$(dirname "${BASH_SOURCE[0]}")/verify-cleanup.sh"

# #2787 — the forge-isolation half. Sourced here, after the git-isolation block,
# before the export block and before any test runs, because the ordering IS the
# behaviour: a test's `gh` call reads whatever is exported by the time the pool
# starts it. Why the empty config dir is not enough, why the shim answers
# availability probes, and why the violation check is the loop's and never the
# test's, all moved to that file with the code.
#
# $1 is where this run's per-job violation logs go: RUN_DIR, so the whole run's temp
# state — captures, records, logs — is one 0700 directory the EXIT trap removes.
#
# $2 is a directory named instead, taken from the loop's OWN argv by the cleanup
# half's scanner (`forge_parse_job_log_dir`) — the one caller that must read the
# records after that trap has fired is the attribution canary, which runs the loop as
# a fixture. A flag and never an environment value: an inherited one would hand every
# nested run the OUTER run's directory and the shipped default placement under
# concurrency would never be judged. The argument moves records, it never merges them.
. "$(dirname "${BASH_SOURCE[0]}")/verify-forge-isolation.sh" "$RUN_DIR" "$(forge_parse_job_log_dir "$@")"
# Same hard name check as the other halves: a half that loads without its
# functions would leave the loop reporting "no test touched a forge" without ever
# having looked, which is the exact silent pass this gate exists to remove.
# The three names are the whole gate's read path — the arming half dot-sources the
# record half, so a record file that failed to load would leave the loop counting
# nothing and calling that cleanliness.
for _forge_fn in forge_violations_for forge_job_log_path record_forge_calls forge_violated forge_job_verdict forge_violation_report forge_read_note; do
  if [ "$(type -t "$_forge_fn")" != function ]; then
    echo "error: verify-loop: lib/verify-forge-isolation.sh did not define $_forge_fn — the forge gate is broken; refusing to run" >&2
    exit 2
  fi
done
unset _forge_fn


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


# #1365 — the watchdog half (#1014: the per-test bound, the descendant-tree
# kill, and the timeout marker) lives in verify-kill.sh so each file stays under
# the §12 500-line cap. Sourced FIRST: verify-pool.sh calls run_test_with_timeout
# and kill_process_tree, and the watchdog calls collect_tree back out of the pool
# file, so the two halves are mutually dependent and the hard name checks below
# run only once both are loaded.
. "$(dirname "${BASH_SOURCE[0]}")/verify-kill.sh"
for _kill_fn in run_test_with_timeout kill_process_tree mark_timeout prepend_timeout_line; do
  if [ "$(type -t "$_kill_fn")" != function ]; then
    echo "error: verify-loop: lib/verify-kill.sh did not define $_kill_fn — the watchdog is broken; refusing to run" >&2
    exit 2
  fi
done
unset _kill_fn

# #1365 — the bounded job pool runs the tests collected below; it calls
# run_test_with_timeout and kill_process_tree, so it is sourced after both are defined.
. "$(dirname "${BASH_SOURCE[0]}")/verify-pool.sh"


# #1365 — the reporting half (summary, digest, #827 echo) lives in
# verify-report.sh so each file stays under the §12 500-line cap. Sourced
# unconditionally: `report_results` below is the only exit path for a run that
# collected tests, so a missing half would otherwise surface as "the suite
# printed nothing and exited 0". The same named check the pool gets.
. "$(dirname "${BASH_SOURCE[0]}")/verify-report.sh"
# #2787 — the degraded-gate verdict, checked by name beside the reporter's own
# functions: a missing half would let a run whose gate never armed report the pass
# this half exists to refuse.
. "$(dirname "${BASH_SOURCE[0]}")/verify-forge-verdict.sh"
for _verify_fn in report_results emit_tally forge_gate_verdict; do
  if [ "$(type -t "$_verify_fn")" != function ]; then
    echo "error: verify-loop: lib/verify-report.sh did not define $_verify_fn — the reporter is broken; refusing to run" >&2
    exit 2
  fi
done
unset _verify_fn

# #1404 — the out-of-band verdict channel (lib/verify-report-file.sh). When the
# caller sets VERIFY_REPORT_FILE to an absolute path, the loop writes its own
# verdict there — one failing test path per line plus a `FAILED-TESTS: <n>`
# trailer — AFTER every test has finished, and scrubs the variable from every
# test child's environment (`env -u` in verify-kill.sh's run_test_with_timeout)
# so a test cannot learn the path. The commit-pr baseline probe reads failing
# names ONLY from that file, never from the stream: the stream's `FAILED:`
# markers are an ordinary string a test can print, and a test that prints the
# whole triad the loop prints (per-file marker + count-matched summary + a
# non-zero `P:/F:` tally) is indistinguishable from the loop's own verdict —
# which is how a green base came to excuse a change-caused failure and the
# cycle pushed. See that file's header for the contract and the write
# discipline. Same hard name check as the other halves: a missing half here
# would leave the driver reading a stream it must not read, which is the bug
# this exists to close, so `write_verify_report` is not optional when the
# reporter is loaded.
. "$(dirname "${BASH_SOURCE[0]}")/verify-report-file.sh"
for _report_fn in write_verify_report; do
  if [ "$(type -t "$_report_fn")" != function ]; then
    echo "error: verify-loop: lib/verify-report-file.sh did not define $_report_fn — the out-of-band verdict channel is broken; refusing to run" >&2
    exit 2
  fi
done
unset _report_fn

# The channel is opt-in, and only in the shape it was designed for. A relative
# path would resolve against whatever cwd the gate runs in, so the report could land
# anywhere in the tree — an unattributable outcome beats a stray write. An unusable
# value is announced, dropped, and the run proceeds: what the offline suite and CI
# run in.
if [ -n "${VERIFY_REPORT_FILE:-}" ] && [ "${VERIFY_REPORT_FILE#/}" = "$VERIFY_REPORT_FILE" ]; then
  echo "warn: verify-loop: VERIFY_REPORT_FILE must be an absolute path; got '${VERIFY_REPORT_FILE}', ignoring the out-of-band report" >&2
  VERIFY_REPORT_FILE=""
fi

# The source above is not optional and not best-effort: a missing, truncated or
# stale verify-pool.sh surfaces as command-not-found and the tests would still be
# reported as passing. Each name is checked and the failure named, so a broken pool
# is a hard stop rather than a suite whose verdict nobody earned. `collect_tree` is
# the descendant walk both the watchdog and the interrupt handler depend on; without
# it a hung test's top process dies, its tree is orphaned, and the timeout still
# reports correctly.
for _pool_fn in pool_collect run_pool interrupt_now collect_tree start_job; do
  if [ "$(type -t "$_pool_fn")" != function ]; then
    echo "error: verify-loop: lib/verify-pool.sh did not define $_pool_fn — the test pool is broken; refusing to run" >&2
    exit 2
  fi
done
unset _pool_fn

# pgrep powers the descendant kill; without it only the top-level test
# process would be killed (descendants orphaned). Warn, do not fail.
if ! command -v pgrep >/dev/null 2>&1; then
  echo "warn: verify-loop: pgrep not found — on timeout only the top-level test process will be killed (descendants may be orphaned)" >&2
fi

# --- #1028 — parse the --digest flag, and the host-sizing flag.
#
# Both parse BEFORE the usage check so a bare flag with no files is still a usage
# error. `--digest` stays position-pinned (test-ci-verify-digest.ts pins that argv
# shape); the other flag is accepted anywhere, which is what lets a gate carry it
# either side of the test glob (test-verify-loop-jobs-from-host.ts case 4). A flag is
# never a test path: each recognised word is `shift`ed out of "$@", so the pool only
# collects real paths and `pool_collect`'s `--` guard stays intact.
#
# An unrecognised dash-leading word is a usage error too, not a test path: a typo'd
# flag that fell through the `*` arm was collected and reported "no such file", a run
# whose real tests never got the flag's behaviour. `--` itself still reaches the pool's
# own guard, so the documented `-- <files>` shape is unaffected.
DIGEST=0
if [ "$#" -gt 0 ] && [ "$1" = "--digest" ]; then
  DIGEST=1
  shift
fi
# #1365 follow-up — --jobs-from-host: size the pool from the host CPU count when
# the caller did not name a number. Opt-in, and this repo's own develop gate
# (.pi/verify-cmd) passes it: the host-derived width
# (max(2, min(16, cpus - 2)), see host_job_count) keeps that gate inside
# PI_ENSEMBLE_VERIFY_TIMEOUT_MS. CI names its width outright in the step's
# PI_ENSEMBLE_VERIFY_TEST_JOBS environment value, because ubuntu-latest's 4 vCPUs
# are below host_job_count's first larger width. The flag lives on the script
# rather than inline in .pi/verify-cmd for the reason recorded there and in
# docs/configuration.md (the accept guard's A5 arm, #1125, since retired to a path
# tripwire), so the spelling is kept because it works, not because a guard requires
# it.
VERIFY_JOBS_FROM_HOST=0
_args=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --jobs-from-host) VERIFY_JOBS_FROM_HOST=1 ;;
    # Consumed by the isolation half, which this file sources with "$@" BEFORE this
    # loop runs. Shifted out here too because the pool is handed this loop's surviving
    # argv: a token left behind would be collected as a TEST FILE, and the run would
    # report a failure named after a directory. Only the FLAG is shifted — the loop's
    # trailing `shift` drops the value, so `shift 2` would eat the first test too and
    # the suite would run one test short while still reporting success.
    --job-log-dir) shift ;;
    --) _args+=("$1") ;;
    --*)
      echo "usage: verify-loop.sh [--digest] [--jobs-from-host] <file> ..." >&2
      echo "error: verify-loop: unknown option '$1'" >&2
      exit 2
      ;;
    *) _args+=("$1") ;;
  esac
  shift
done
set -- ${_args[@]+"${_args[@]}"}

if [ "$#" -eq 0 ]; then
  echo "usage: verify-loop.sh [--digest] [--jobs-from-host] <file> ..." >&2
  exit 2
fi

# The run's two private temp dirs and the one EXIT trap that removes everything on
# every exit path (see verify-cleanup.sh for what it removes and the `|| :`
# discipline that keeps a failed rm from flipping the verdict). #1365: the per-test
# capture is the whole $RUN_DIR.
run_scratch_dirs

# The interrupt path (interrupt_now, lib/verify-tree.sh) calls `_extra_cleanup` too,
# and the pool used to reach it through a silent `type -t` probe — so a rename made
# Ctrl-C look clean while the run's temp state stayed on disk. Hard name check.
if [ "$(type -t _extra_cleanup)" != function ]; then
  echo "error: verify-loop: _extra_cleanup is missing — the interrupt path cannot clean the run's temp state; refusing to run" >&2
  exit 2
fi

names=()
# #1365: collect the tests, run them, then replay each job's result in argument
# order. RUN_DIR is passed explicitly so the pool never depends on an ambient temp
# name; the INT/TERM traps sit between collect and drain so a Ctrl-C during the drain
# reaches `interrupt_now` and reaps every job's tree. #2449 — the ceiling's offenders
# are joined to `names` below so the summary, the tally and the report count them.
pool_collect "$RUN_DIR" -- "$@"
total=${#JOB_TESTS[@]}
# The `index<TAB>path` map the read note reads back, built once after collection from
# the pool's own array. The record half holds the per-job tallies and the replay holds
# the paths, and only their pairing says WHICH test made the reads — so the map is
# handed down rather than re-derived inside the note, which cannot reach a name it
# never collected. Kept out of the replay loop itself because that loop reads
# `JOB_TESTS` for its own purposes and the note must not depend on the order those
# reads happen in.
FORGE_READ_MAP=""
for ((i = 0; i < total; i++)); do
  FORGE_READ_MAP="${FORGE_READ_MAP:+$FORGE_READ_MAP
}$i	${JOB_TESTS[$i]}"
done
trap 'interrupt_now 130' INT
trap 'interrupt_now 143' TERM
run_pool "$VERIFY_TEST_JOBS"
for ((i = 0; i < total; i++)); do
  t="${JOB_TESTS[$i]}"
  cap="${JOB_CAP[$i]}"
  # `local_job_rc`, never `rc`: `run_test_with_timeout` (lib/verify-kill.sh) and
  # `record_job_timing` (lib/verify-timing.sh) both bind a LOCAL named `rc`, so an
  # assignment to `rc` here was scoped away by the call below and the replay read a
  # stale value — a failing test came back 0, echoed its output and exited 0 with no
  # `FAILED:` marker. One name, one owner.
  local_job_rc="${JOB_EXIT[$i]}"
  timed_out=0
  if [ -f "$RUN_DIR/$i.timeout" ]; then timed_out=1; fi
  record_job_timing "$i" "$local_job_rc" "$timed_out"
  # #2787 — the forge verdict for this job, in the half that owns the record. It
  # counts the BYTES of this job's own log (never a log shared between jobs), keeps
  # the named calls, prints the self-explaining lines into the capture, and hands
  # back the exit code the branch below reads — which is `$local_job_rc` unchanged
  # when the record is clean, so a test that failed its own assertion is never
  # reported as passing. The verdict is the RECORD's and not the shim's exit code,
  # because a test that wraps a forge read in try/catch — normal, honest test code —
  # returns 0 and would otherwise pass. THE ONLY CALL of the recorder: it removes the
  # job's log as it counts, so a second call would read an absent file and report the
  # clean answer for a job that had just been charged.
  if [ "$(type -t forge_job_verdict 2>/dev/null)" = function ]; then
    forge_job_verdict "$i" "$RUN_DIR" "${JOB_VLOG[$i]:-}" "$cap" "$t" "$local_job_rc"
    local_job_rc=$?
  fi
  if [ "$local_job_rc" -eq 0 ]; then
    if [ "$DIGEST" -eq 0 ]; then
      cat "$cap"
    fi
  else
    names+=("$t")
    # The timeout is the MARKER, not the exit code: rc==214 is an ordinary exit
    # code a test may return, and only this file says the watchdog fired.
    if [ "$DIGEST" -eq 0 ]; then
      if [ "$timed_out" -eq 1 ]; then
        echo "FAILED: $t (timed out after ${VERIFY_TEST_TIMEOUT_S}s)"
      else
        echo "FAILED: $t"
      fi
      if forge_violated "$i" "$RUN_DIR"; then
        # Named on the loop's own stream, not only in the capture: the shim's stderr
        # belongs to the test and a test that swallowed it can drop the line, while
        # this line is what tells a reader WHY an otherwise-green-looking test failed.
        # The count is BYTES and the named calls ride with it — the half that owns
        # the record prints both, so a reader can tell one `gh pr create` from forty
        # `gh pr view`s, which is the difference between a fixture that scripted the
        # wrong thing and one that posted to a real repository.
        forge_violation_report "$i" "$RUN_DIR" "$t" "${JOB_VLOG[$i]:-}"
      fi
      cat "$cap"
    fi
  # #827 — keep this test's capture so its `✗` lines can be repeated after the
  # summary and emitted in #1028 digest mode. #1365: the copy lives INSIDE $RUN_DIR,
  # this run's private 0700 directory, and a failure degrades to the empty-placeholder
  # path below — the old `|| exit 2` in ${TMPDIR:-/tmp} threw away a finished verdict.
  capfile="$(mktemp "$RUN_DIR/keep-$i.out.XXXXXX" 2>/dev/null)"
    if [ -z "$capfile" ] || ! cp "$cap" "$capfile"; then
      # Could not keep a copy — degrade gracefully: the test has already failed
      # and its output was printed above, so a missing echo is a cosmetic gap in
      # the tail, not a new failure. Do NOT register the capfile, so the echo loop
      # below skips it. The placeholder keeps names/_extra_captures index-aligned
      # for the digest, and `|| true` around the echo's `grep -F -- "✗" ""` swallows
      # the invalid-file-name error an empty entry would otherwise raise.
      echo "warn: verify-loop: could not capture output of $t for the tail echo; its ✗ lines will be absent from the summary tail" >&2
      [ -n "$capfile" ] && rm -f "$capfile"
      _extra_captures+=("")
    else
      _extra_captures+=("$capfile")
    fi
  fi
done

# #2787 — a degraded forge gate fails the RUN rather than warning past it (its own
# sourced half; shares only `names`/`_extra_captures` with this replay).
forge_gate_verdict

# #2787 — the read tally. One note line, on stdout, after the replay and before the
# reporting half, naming the tests whose calls the shim refused as reads. It is here
# rather than in `report_results` because the reporter's stdout contract is pinned
# (digest mode prints exactly `P: <n>  F: 0` on an all-pass run, and normal mode
# prints nothing), and a disclosure that belongs to the GATE travels with the gate:
# a run whose gate armed nothing gets no note, because it recorded nothing.
if [ "$(type -t forge_read_note 2>/dev/null)" = function ]; then
  forge_read_note "$RUN_DIR" "$FORGE_READ_MAP"
fi

# The ceiling verdict and the `TIME <seconds> <file>` lines are emitted by
# emit_run_timings, in verify-timing.sh — the half that owns both records, and
# where the rule that they run only after the replay is documented.
emit_run_timings

# Nothing ran (every argument was skipped): refuse rather than pass vacuously.
if [ "$total" -eq 0 ]; then
  echo "verify-loop: no tests ran" >&2
  exit 3
fi

# The pass/fail tally line and the whole reporting half live in
# verify-report.sh (sourced above) — see that file for the digest/echo contract,
# the 800-char tail-window rationale, and the #1365 check that the failure names
# and the captured outputs are still index-aligned before anything is reported.
report_results "$total"

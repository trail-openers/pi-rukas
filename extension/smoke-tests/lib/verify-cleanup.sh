#!/usr/bin/env bash
# Issue #2787 — the cleanup half of verify-loop.sh.
#
# Why this half is not in verify-loop.sh: that file sits AT the AGENTS.md §12
# 500-line cap, so the isolation lives here and the loop sources it — the same
# shape #1145 (verify-git-env.sh), #1365 (verify-kill.sh / verify-pool.sh),
# #1878 (verify-timing.sh) and #2787's forge half took for the other halves.
# `_extra_cleanup` was the natural thing to move: it is the loop's only shell
# function, and every variable it touches is a loop-global it is allowed to see.
#
# `_extra_cleanup` runs from the loop's EXIT trap AND from the interrupt path in
# verify-tree.sh, which is why it has to stay a plainly-named global function
# defined before both of those are wired up.
#
# Every removal carries `|| :`, and that is load-bearing rather than defensive
# noise. The trap's last command's status becomes the shell's exit status, so one
# command that can fail inside cleanup turns `exit 1` into `exit 0`: the suite
# reports a FAILURE and the gate passes. `${_extra_captures[*]:-}` is deliberately
# UNQUOTED — word-splitting is wanted, one argument per path — and an unreadable
# RUN_DIR or a root-owned ledger temp can therefore reach the tail and decide the
# verdict. A cleanup that can fail must never be the thing that decides anything.
#
# The three temp dirs are the leaks this half closed one at a time. Each is
# exported near the top of the loop and each was, at some point, never removed:
# every gate run left a 0700 directory in TMPDIR for the life of the machine, and
# a suite re-run in a loop accumulates them. `${VAR:+…}` guards the unset case,
# because a half that allocated nothing must not `rm -rf ""`.

# Echo the value of `--job-log-dir <path>` in the arguments it is given, and
# nothing when the flag is absent (#2787). It lives here, in the half the loop
# sources FIRST, because the isolation half is sourced with this answer as one of
# its arguments — a scanner defined by the file that consumes it would not exist
# yet at the source line. Returns 2 when the flag was given no value, so a typo is
# a usage error rather than a run that silently kept its records in the run dir.
forge_parse_job_log_dir() {
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--job-log-dir" ]; then
      if [ "$#" -lt 2 ]; then
        echo "error: verify-loop: --job-log-dir needs a path" >&2
        return 2
      fi
      printf '%s' "$2"
      return 0
    fi
    shift
  done
  return 0
}

# Removes the run's temp state: the failure captures, RUN_DIR, the per-run
# isolation dirs the git and forge halves allocated, and the per-run fixture tmp
# dir. Safe to call twice (the interrupt path and the EXIT trap both do).
#
# Every name below is one THIS run allocated, and each has exactly one writer. A
# cleanup that also cleared a name nothing in the run ever set would silently
# delete whatever an inherited value happened to point at, so the old
# `_ledger_tmp_dir` row is gone rather than kept as insurance: the ledger scratch
# dir is created and removed inside `merge-guard-helpers.ts`, and the loop never
# assigned the shell name.
_extra_cleanup() {
  rm -f ${_extra_captures[*]:-} || :
  if [ -n "${RUN_DIR:-}" ]; then rm -rf "$RUN_DIR" || :; fi
  # #1145 round 3 — the git-isolation dir exported at the top of the loop (`HOME`,
  # `XDG_CONFIG_HOME`, an empty `GIT_CONFIG_GLOBAL`).
  if [ -n "${_git_iso:-}" ]; then rm -rf "$_git_iso" || :; fi
  # #2787 — the forge-isolation dir (the empty config dirs and the shims). Its own
  # half also removes it when it declines to install, which is a different branch:
  # that one is a failed allocation being rolled back, this one is a normal run
  # finishing. The per-job violation logs are NOT removed here: they live in RUN_DIR
  # above (or in the caller's log directory, when one was named), and a cleanup that
  # deleted them before the replay had read them would turn a real forge call into an
  # absent record — the shape the gate must never read as a pass.
  if [ -n "${_forge_iso:-}" ]; then rm -rf "$_forge_iso" || :; fi
  if [ -n "${_fixture_tmp:-}" ]; then rm -rf "$_fixture_tmp" || :; fi
}

# run_scratch_dirs — allocate the run's two private temp dirs and install the EXIT
# trap that removes them. Grouped with `_extra_cleanup` because the three names
# (`RUN_DIR`, `_fixture_tmp`, `_extra_captures`) and the trap are one contract: a
# dir allocated without the trap registered is a dir no exit path ever removes, and
# the trap firing before the dirs exist cleans nothing. Split for the §12 line cap;
# the loop calls this once, after its usage check, before it sources the halves that
# write into RUN_DIR. The INT/TERM trap is NOT installed here: the loop arms its
# signal half above the first source, because a signal that arrives before this line
# must still leave a verdict rather than a shell killed by the default disposition.
#
# #1606 — the fixture dir exists because dozens of tests mkdtemp under tmpdir()
# with no cleanup and a watchdog SIGKILL defeats any in-process hook; ~40 prefixes
# at one dir per run each exhausted this host's /tmp inodes. It is a SHORT SIBLING
# of RUN_DIR rather than a child: tests bind unix sockets under tmpdir(), and
# macOS's ~49-char TMPDIR leaves little of sun_path's 104. Nested runs nest, which
# is fine. RUN_DIR is 0700 because it holds every job's captured output.
run_scratch_dirs() {
  # The loop allocates RUN_DIR at the top of the file — it must exist before the
  # forge-isolation half is sourced, because that half is handed the directory as an
  # argument. Re-allocating here would replace the name and orphan the directory the
  # EXIT trap no longer knows about: the leak test (test-fixture-tmp-cleanup.ts) reads
  # the leftover as TMPDIR never being cleaned. So an already-allocated dir is kept.
  if [ -z "${RUN_DIR:-}" ]; then
    RUN_DIR="$(mktemp -d "${TMPDIR:-/tmp}/verify-loop.XXXXXX")" || exit 2
    chmod 700 "$RUN_DIR" 2>/dev/null || true
  fi
  _fixture_tmp="$(mktemp -d "${TMPDIR:-/tmp}/vl.XXXXXX" 2>/dev/null)" || _fixture_tmp=""
  if [ -n "$_fixture_tmp" ]; then export TMPDIR="$_fixture_tmp"; fi
  _extra_captures=()
  trap '_extra_cleanup' EXIT
}

#!/usr/bin/env bash
# Issue #2787 — the signal half of verify-loop.sh: the pre-pool INT/TERM handler
# the loop installs as the FIRST executable thing in the file.
#
# Why this half is not in verify-loop.sh: that file sits AT the AGENTS.md §12
# 500-line cap, so the handler lives here and the loop sources it and traps on it —
# the same shape #1145 (verify-git-env.sh), #1365 (verify-kill.sh / verify-pool.sh),
# #1878 (verify-timing.sh) and #2787's cleanup / forge halves took for the others.
# Moving the handler OUT is the point: the defect this closes was the trap sitting
# BELOW the sourcing, so the sourcing window had no handler at all.
#
# `interrupt_now` (verify-tree.sh) is the real teardown — walk the job trees,
# SIGTERM, poll, SIGKILL, reap, `_extra_cleanup`, `exit <code>` — and verify-pool.sh
# loads it long after this file. So the early handler calls it only when it exists
# AND the pool has started a job: before the pool exists there is no tree to take
# down, and calling a name that is not defined is command-not-found, which under the
# loop's `set -u` aborts the loop inside its own signal handler. An early signal
# therefore has nothing to take down yet — no job has started and the run's temp dirs
# may not exist — and what it must still not do is die by the default disposition,
# which leaves the shell dead with no verdict at all. The exit code is the shell
# convention the real handler uses too: 130 for SIGINT, 143 for SIGTERM.
#
# The trap is armed by verify-loop.sh's source line (see the comment there for why
# `source … | cat` would silently install nothing), and the loop re-installs
# `interrupt_now` once the pool has collected its jobs.

# _verify_early_interrupt <code> — the pre-pool INT/TERM handler: take down any
# job the pool HAS started, clean the run's temp state if it exists, and exit with
# the signal convention.
#
# The tree teardown is a guarded call into the pool's own handler rather than a
# second implementation of it: a second owner of the walk is how an orphan survives
# (see verify-tree.sh, which is the single owner of `collect_tree` and
# `kill_process_tree`). Before the pool loads there is no tree to take down, so the
# guard is exactly the difference between "no jobs yet" and "jobs running".
_verify_early_interrupt() {
  local _vei_code="$1"
  # Re-entry guard, the same one interrupt_now installs: a second Ctrl-C during the
  # teardown must not restart a half-finished pass.
  trap '' INT TERM
  # `set -u` is the loop's, and a half this early cannot assume a name was set —
  # every read below is `${VAR:-}` for that reason.
  if [ "$(type -t interrupt_now)" = function ] && [ "${#POOL_STARTED[@]}" -gt 0 ]; then
    interrupt_now "$_vei_code"
  fi
  # interrupt_now exits, so reaching here means the pool handler was not reachable
  # (no pool yet, or no job had started). The run's temp state is still this shell's
  # to remove, and `exit` below must not be skipped by a cleanup that failed.
  if [ -n "${_extra_captures[*]:-}" ] || [ -n "${RUN_DIR:-}" ] || [ -n "${_git_iso:-}" ] ||
    [ -n "${_forge_iso:-}" ] || [ -n "${_fixture_tmp:-}" ]; then
    _extra_cleanup
  fi
  exit "$_vei_code"
}

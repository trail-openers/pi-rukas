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

# Removes the run's temp state: the failure captures, RUN_DIR, the ledger temp
# dir, and the per-run isolation dirs the git and forge halves allocated. Safe to
# call twice (the interrupt path and the EXIT trap both do).
_extra_cleanup() {
  rm -f ${_extra_captures[*]:-} || :
  if [ -n "${RUN_DIR:-}" ]; then rm -rf "$RUN_DIR" || :; fi
  if [ -n "${_ledger_tmp_dir:-}" ]; then rm -rf "${_ledger_tmp_dir}" || :; fi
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

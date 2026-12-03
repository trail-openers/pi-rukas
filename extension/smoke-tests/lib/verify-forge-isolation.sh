#!/usr/bin/env bash
# Issue #2787 — the forge-isolation half of verify-loop.sh: every test child runs
# with no forge credential and a refusing `gh`/`glab` in front of PATH, and the
# loop fails any test that reached one.
#
# Why this half is not in verify-loop.sh: that file sits AT the AGENTS.md §12
# 500-line cap, so the isolation lives here and the loop sources it — the same
# shape #1145 (verify-git-env.sh), #1365 (verify-kill.sh / verify-pool.sh) and
# #1878 (verify-timing.sh) took for the other halves.
#
# The failure this closes is not hypothetical. `test-headless-supervised-child.ts`
# spawns the real `cli.ts work`, which resolves the forge from the repo's own
# remote and posts a handoff comment through the caller's `gh` login: runs of the
# OFFLINE suite posted ten handoff comments on public issues of this repository.
# The loop is the one choke point every offline test passes through (`.pi/verify-cmd`,
# CI, and the gate an agent runs by hand all call it), so the boundary belongs here
# rather than in each test — a rule that lives only in per-test discipline is a rule
# the next test can forget.
#
# Three levers, each closing a different door:
#
#   GH_CONFIG_DIR / GLAB_CONFIG_DIR — an EMPTY per-run directory, so neither CLI
#   finds the operator's stored credential. Exported, not unset: a CLI with no
#   config dir falls back to the real home, which is exactly the leak.
#   GH_TOKEN / GITHUB_TOKEN / GLAB_TOKEN / GITLAB_TOKEN / GH_ENTERPRISE_TOKEN /
#   GITLAB_ACCESS_TOKEN — unset. A token in the environment is a credential that
#   needs no config file, and CI exports one for the checkout's own job.
#   A PATH prefix with refusing `gh` and `glab` — the door the two above do NOT
#   close: a test can still reach a forge with a token it built itself, or on a
#   host whose CLI is already authenticated and needs no token. The shim is what
#   makes a real forge call a loud, recorded event rather than a silent success.
#
# Why the shim answers `--version` / `--help` / `version` itself: a dozen offline
# tests probe CLI availability (`command -v gh`, `gh --version`) and must keep
# working, and those calls cannot post anything. Answering them by exec-ing the
# REAL binary found later on PATH keeps the probe honest — the shim reports the CLI
# the host actually has, so a test that branches on availability still branches the
# same way it did before this file existed.
#
# Why the violation line carries the shim name and the FIRST argument only: the
# remaining arguments are where a handoff body sits. The whole point of the gate is
# that the loop never writes what a test tried to publish — a comment body can
# carry the operator's paths, an issue's text, or a token, and none of it belongs in
# a log file another user of a shared host might read.
#
# Why the check is the loop's and never the test's: a test that swallows the shim's
# exit code (a forge read wrapped in try/catch is normal, honest test code) would
# otherwise pass while its comment reached the public repository. The loop inspects
# the per-run violation log after every job and counts a non-empty log as that
# test's failure regardless of what the test reported — silence is never a pass.
#
# Sourced, never executed: no `set -u` here (verify-loop.sh sets it), and every
# name is defined before use in the sourcing order.

# Token names stripped from every test child. `test-verify-loop-forge-isolation.ts`
# fails if a child can still see one, and the same list is what the shim's
# refusal is designed to be the last line of defence against — the two must not
# drift apart.
VERIFY_FORGE_TOKEN_VARS="GH_TOKEN GITHUB_TOKEN GLAB_TOKEN GITLAB_TOKEN GH_ENTERPRISE_TOKEN GITLAB_ACCESS_TOKEN"

# Allocate the isolation dir. A host with an unwriteable TMPDIR gets no isolation,
# which is announced rather than silently skipped: a green suite without the gate
# would read as "no test touched a forge", and it would not mean that.
_forge_iso=""
_forge_iso_err=""
if ! _forge_iso="$(mktemp -d "${TMPDIR:-/tmp}/verify-loop-forgeiso.XXXXXX" 2>/dev/null)"; then
  _forge_iso=""
fi
if [ -n "$_forge_iso" ]; then
  chmod 700 "$_forge_iso" 2>/dev/null || true
  mkdir -p "$_forge_iso/gh-config" "$_forge_iso/glab-config" "$_forge_iso/shims" 2>/dev/null \
    || _forge_iso_err="could not create the isolation subdirectories"
fi
if [ -z "$_forge_iso" ] || [ -n "$_forge_iso_err" ]; then
  echo "warn: verify-loop: could not allocate the forge-isolation dir${_forge_iso_err:+ ($_forge_iso_err)} — tests run WITHOUT forge isolation and MAY reach a real gh/glab with this host's credential" >&2
  if [ -n "$_forge_iso" ]; then rm -rf "$_forge_iso" 2>/dev/null || :; fi
  _forge_iso=""
  _forge_shim_dir=""
  _forge_violations=""
else
  export GH_CONFIG_DIR="$_forge_iso/gh-config"
  export GLAB_CONFIG_DIR="$_forge_iso/glab-config"
  # `unset`, not an empty export: an empty string still reaches the CLI, and some
  # builds treat "present but empty" differently from absent.
  # shellcheck disable=SC2086
  unset $VERIFY_FORGE_TOKEN_VARS
  _forge_violations="$_forge_iso/violations.log"
  _forge_shim_dir="$_forge_iso/shims"
  # Generated rather than shipped as fixtures: the shims must be the thing the
  # running loop uses, and a checked-in copy can drift from the generator below
  # without either side failing.
  _forge_shim_ok=1
  for _forge_cli in gh glab; do
    cat >"$_forge_shim_dir/$_forge_cli" <<'FORGE_SHIM_EOF'
#!/bin/sh
# Generated by smoke-tests/lib/verify-forge-isolation.sh (#2787). Refusing
# stand-in for the forge CLI inside the offline smoke suite: an availability
# probe is answered by the real binary, anything else is recorded and refused.
# Do not edit here — edit the generator.
name=$1
shift
case "$1" in
  --version|--help|version|-V|-h)
    real=$(env PATH="$FORGE_SHIM_SAVED_PATH" command -v "$name" 2>/dev/null)
    if [ -n "$real" ]; then exec "$real" "$@"; fi
    echo "$name: offline smoke suite has no forge CLI on this host" >&2
    exit 127
    ;;
esac
if [ -n "${FORGE_VIOLATION_LOG:-}" ]; then
  printf 'FORGE-CALL %s %s\n' "$name" "${1:-}" >>"$FORGE_VIOLATION_LOG" 2>/dev/null
fi
printf '%s\n' "REFUSED [verify-loop #2787]: an offline smoke test invoked the real '$name' (verb: ${1:-<none>}). The offline suite runs with no forge credential and must never reach a real repository. Inject a fake gh/glab on PATH, or PI_ENSEMBLE_FORGE=none." >&2
exit 97
FORGE_SHIM_EOF
    if ! chmod 755 "$_forge_shim_dir/$_forge_cli" 2>/dev/null; then
      echo "warn: verify-loop: could not make the $_forge_cli shim executable — a test could reach a real $_forge_cli" >&2
      _forge_shim_ok=0
    fi
  done
  if [ "$_forge_shim_ok" -ne 1 ]; then
    # Half a gate is worse than an announced absence: with a missing shim the
    # violation log can only ever be written by the OTHER CLI, so a run would
    # report "no test touched a forge" for the CLI whose shim never ran.
    _forge_shim_dir=""
    _forge_violations=""
  else
    # The shims resolve the REAL CLI through this copy of PATH taken before the
    # prefix went on, so a probe cannot resolve to the shim and recurse. The
    # prefix is prepounced on the copy, not stripped from PATH after the export.
    export FORGE_SHIM_SAVED_PATH="$PATH"
    export PATH="$_forge_shim_dir:$PATH"
    export FORGE_VIOLATION_LOG="$_forge_violations"
  fi
fi
unset _forge_cli _forge_iso_err _forge_shim_ok

# The violation log for one finished test. Called from verify-loop.sh's replay loop
# after each job, with the log as the loop saw it at run start ($1) and the capture
# directory as $2 — the same 0700 per-run directory every other per-job artefact
# lives in, so the whole run's temp state is still removed as one unit and no second
# cleanup path has to be trusted to run.
#
# Side effects only, and both are the ones the gate needs: the byte count the test
# appended is written to $2/<idx>.forgecalls, and the log is truncated back to zero
# so the next job's count is its own. Two jobs sharing one log with no reset would
# report the first offender's call against every later test, which is a gate that
# names the wrong file — the failure mode this whole half exists to remove.
record_forge_calls() {
  local idx="$1" run_dir="$2" size=0
  if [ -z "$_forge_violations" ] || [ -z "$run_dir" ]; then return 0; fi
  if [ -f "$_forge_violations" ]; then size=$(wc -c <"$_forge_violations" 2>/dev/null); fi
  case "$size" in ''|*[!0-9]*) size=0 ;; esac
  if ! : >"$run_dir/$idx.forgecalls" 2>/dev/null; then return 0; fi
  printf '%s\n' "$size" >"$run_dir/$idx.forgecalls" 2>/dev/null || return 0
  : >"$_forge_violations" 2>/dev/null || true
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

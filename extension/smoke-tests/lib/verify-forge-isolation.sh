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
# OFFLINE suite posted handoff comments on public issues of this repository.
# The loop is the one choke point every offline test passes through (`.pi/verify-cmd`,
# CI, and the gate an agent runs by hand all call it), so the boundary belongs here
# rather than in each test — a rule that lives only in per-test discipline is a rule
# the next test can forget.
#
# Three levers, each closing a different door:
#
#   GH_CONFIG_DIR / GLAB_CONFIG_DIR — an EMPTY per-run directory, so neither CLI
#   finds the operator's stored credential. Exported, not unset: a CLI with no
#   config dir falls back to the real home, which is exactly the leak. They are
#   also NOT in verify-kill.sh's `env -u` list, which used to carry GH_CONFIG_DIR
#   and deleted this export on its way to the child.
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
# REAL binary keeps the probe honest — the shim reports the CLI the host actually
# has, so a test that branches on availability branches the same way it did before
# this file existed. The real binary is stamped in at generation time and the
# result is checked by running the shim, not by trusting a run-time lookup.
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

# The marker a test that spawns the real headless CLI asks for (#2787, exported
# below only after the shims self-check, and read by
# smoke-tests/lib/require-forge-isolation.ts). It is deleted FIRST because it is
# this run's STATEMENT about the boundary this run armed, and never inherited: a
# marker from an ambient shell, or from an outer loop when a test runs the loop as
# a fixture (what the forge canary does for every one of its cases), would let a
# child believe a boundary exists that nobody armed. A statement the run does not
# have to make is a statement that can be false.
unset VERIFY_LOOP_FORGE_ISOLATED

# The violation log follows the same rule as the marker (#2787). The generator
# below points FORGE_VIOLATION_LOG at this run's own file, but it must not START
# from an inherited one: when a test runs the loop as a fixture — the forge canary
# spawns `runLoop` for every case — the nested loop's self-check and refusal lines
# would otherwise append to the OUTER log and be charged to whichever job the
# parent records next, so a suite that touched no forge reports an offender it
# never ran. Deleting it first makes this run's log this run's own; a nested run
# inherits nothing and writes only what its own children called.
unset FORGE_VIOLATION_LOG

# Credential names stripped from every test child, by NAME SHAPE rather than by
# an enumerated list. `test-verify-loop-forge-isolation.ts` fails if a child can
# still see one, and the same list is what the shim's refusal is designed to be
# the last line of defence against — the two must not drift apart.
#
# The model API keys are here because the OFFLINE suite must not spend tokens,
# and a child that reached a model would be both the most expensive and the least
# visible way for that to happen. verify-kill.sh's `env -u` carries the forge
# names but no model keys, so before this line an ambient ANTHROPIC_API_KEY
# reached every test child — caught by the canary's own watchlist probe, not by
# inspection.
#
# Shape, not a list, for the rest: the canary's first green run still leaked
# `FLINT_KEY`, because an enumerated list only strips the vendor names someone
# thought to write down, and the suite runs on hosts whose set is not this one's
# (a CI image, a contributor's laptop, this repo's own devcontainer each export a
# different set). A name that matches one of these shapes is a credential to this
# gate. A deny-list of exact names leaks the next credential an image starts
# exporting, which is the same failure the empty config dir and the PATH shim
# exist to avoid.
VERIFY_FORGE_TOKEN_VARS="GH_TOKEN GITHUB_TOKEN GLAB_TOKEN GITLAB_TOKEN GH_ENTERPRISE_TOKEN GITLAB_ACCESS_TOKEN"

# Name shapes treated as credentials when deciding what a test child may see.
# `KEY` covers `<VENDOR>_KEY`, the form most SDKs use, and subsumes `API_KEY`;
# the shapes stay distinct so a rename of one family cannot quietly drop out.
# Deliberately NOT matched: PATH-like, HOME-like or locale names — these
# patterns are anchored to the shapes above and the canary fails the run if a
# needed runtime variable disappears, which is the cost side of the trade.
VERIFY_FORGE_TOKEN_PATTERNS="TOKEN KEY SECRET PASSWD PASSWORD CREDENTIAL AUTH"

# The name of the per-job violation logs: `<prefix>.<job-index>.violations`, one per
# job, all of them written into the run's own private directory. The prefix is a
# knob for the same reason the timing record's path and the out-of-band report's path
# are: the attribution canary runs the loop as a fixture and has to read the records
# after the loop's EXIT trap has removed its directory. It is a NAME and nothing more
# — it decides what the files are called, never whether each job gets its own, so no
# spelling of it can restore the one-shared-log shape this gate exists to remove.
# A plain file name (no slash): the directory is the run's, chosen by the loop.
FORGE_JOB_LOG_PREFIX="${FORGE_JOB_LOG_PREFIX:-violations}"
case "$FORGE_JOB_LOG_PREFIX" in
  "" | */* | .* | *" "*)
    if [ -n "${FORGE_JOB_LOG_PREFIX:-}" ]; then
      echo "warn: verify-loop: FORGE_JOB_LOG_PREFIX must be a plain file name; got '${FORGE_JOB_LOG_PREFIX}', using 'violations'" >&2
    fi
    FORGE_JOB_LOG_PREFIX="violations"
    ;;
esac
# The run's own log records are deleted by the loop as it reads each one; the sweep
# of this glob at start-up is what makes a nested or interrupted run's leftovers
# unable to be read as this run's evidence.
FORGE_JOB_LOG_GLOB="$FORGE_JOB_LOG_PREFIX".*.violations

# True when $1 names a credential by shape. Bash 3.2 safe: no mapfile, no
# negative array indexing, and the match is a case-glob rather than a regex so
# the behaviour does not depend on `shopt` state inherited from the caller.
_forge_is_credential_name() {
  local _n="${1^^}" _p
  for _p in $VERIFY_FORGE_TOKEN_PATTERNS; do
    case "$_n" in *"$_p"*) return 0 ;; esac
  done
  # A `_CONFIG_DIR` name is a credential pointer: it names where a CLI will find
  # a stored login. It is stripped by SHAPE here and re-exported to an empty
  # directory below, which is the only config dir a child is allowed to see.
  case "$_n" in *_CONFIG_DIR) return 0 ;; esac
  return 1
}

# Echo the first executable named $2 found on the PATH in $1, and nothing if
# there is none.
#
# The search is done by this shell, not by a `which` handed to PATH. Three
# reasons converged on that: a harness can put a refusing gh/glab earlier on
# PATH (the canary does, deliberately) and become the answer; `command -v` is a
# builtin whose environment assignment POSIX makes TEMPORARY, so the usual
# `PATH=x command -v` form is a silent no-op that searches the outer PATH; and
# /usr/bin/which is a distro alternatives symlink whose target the host chooses.
# Testing [ -x ] against each entry of $1 has none of those failure modes, and
# is portable to the bash 3.2 the rest of this suite holds itself to.
#
# Two rejections, both because a stamp that points at a refusal is worse than no
# stamp: every availability probe in the suite would fail, this file's self-check
# would then call its own shims broken and install no PATH prefix, and the suite
# would go green with the gate off. So a candidate must (a) sit outside the
# suite's own temp dirs and (b) answer --help with exit 0, which a refusing shim
# cannot fake.
#
# No newline trim anywhere: command substitution strips the trailing newline
# already, and the bash spelling of a trim is a syntax error under the shim's
# #!/bin/sh (dash exits 2), which would kill every probe that used it.
_forge_resolve_cli() {
  local _p="$1" _cli="$2" _dir
  local IFS=:
  # The probe candidate runs the CLI's --help, and a forge CLI creates its own
  # config on first run: running that probe with the ambient GLAB_CONFIG_DIR put
  # aliases.yml, config.yml and config.lock into whatever dir the caller was
  # about to hand a test child, which defeats the point of an empty config dir.
  # So the probe runs against a throwaway of its own, removed on every path out
  # of this function.
  local _probe_cfg
  _probe_cfg="$(mktemp -d "${TMPDIR:-/tmp}/verify-loop-probecfg.XXXXXX" 2>/dev/null)" || _probe_cfg=""
  if [ -n "$_probe_cfg" ]; then
    GH_CONFIG_DIR="$_probe_cfg" GLAB_CONFIG_DIR="$_probe_cfg" export GH_CONFIG_DIR GLAB_CONFIG_DIR
  fi
  for _dir in $_p; do
    [ -n "$_dir" ] || continue
    case "$_dir" in
      "${TMPDIR:-/tmp}"* | /tmp/* | /var/tmp/*) continue ;;
    esac
    case "$_dir" in
      *"/verify-loop-forgeiso."*/shims | *"/verify-loop."*/shims) continue ;;
    esac
    [ -x "$_dir/$_cli" ] || continue
    "$_dir/$_cli" --help >/dev/null 2>&1 || continue
    if [ -n "$_probe_cfg" ]; then rm -rf "$_probe_cfg" 2>/dev/null || true; fi
    printf '%s' "$_dir/$_cli"
    return 0
  done
  if [ -n "$_probe_cfg" ]; then rm -rf "$_probe_cfg" 2>/dev/null || true; fi
  printf ''
}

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
  # A degraded gate is a FAILED gate. Announcing it and carrying on made the verdict
  # the tests' own, so a run whose boundary was never armed reported every offline
  # test green with the operator's logged-in `gh` sitting on PATH — the exact
  # exposure the whole half exists to close, arriving as a pass. `verify-loop.sh`
  # reads this name before it reports and fails the run; a warn a caller can ignore
  # is not a gate (AGENTS.md §7: fail in the direction of the blast radius).
  VERIFY_FORGE_GATE_DEGRADED="the forge-isolation dir could not be allocated (mktemp or mkdir failed)"
  if [ -n "$_forge_iso" ]; then rm -rf "$_forge_iso" 2>/dev/null || :; fi
  _forge_iso=""
  _forge_shim_dir=""
  _forge_violations=""
else
  export GH_CONFIG_DIR="$_forge_iso/gh-config"
  export GLAB_CONFIG_DIR="$_forge_iso/glab-config"
  # `unset`, not an empty export: an empty string still reaches the CLI, and some
  # builds treat "present but empty" differently from absent.
  # Credentials are stripped by NAME SHAPE, so the loop has to enumerate the
  # environment and test each name — `unset $LIST` can only ever remove the
  # names someone wrote down, and a shape test needs the names in hand.
  # shellcheck disable=SC2086
  unset $VERIFY_FORGE_TOKEN_VARS
  # The shape sweep. `env` (no args) prints NAME=value; the parameter expansion
  # drops everything after the first `=`, so a value containing `=` cannot be
  # mistaken for a name. The `case` re-check skips non-`NAME=value` lines rather
  # than trusting the format. Bash 3.2 safe: no mapfile, no `readarray`.
  #
  # The two isolation dirs are exempt, and they have to be: they ARE
  # `*_CONFIG_DIR` names, so the sweep that strips a credential POINTER deletes
  # the gate's own empty export along with it, and the child then falls back to
  # `$HOME/.config/gh` — the operator's real login, the exact leak this half
  # exists to close. A sweep has to know which of its own names to keep.
  #
  # No newline trim anywhere: command substitution strips the trailing newline
  # already, and the bash spelling of a trim is a syntax error under the shim's
  # #!/bin/sh (dash exits 2), which would kill every probe that used it.
  while IFS= read -r _forge_line; do
    _forge_name="${_forge_line%%=*}"
    case "$_forge_name" in "" | *"="*) continue ;; esac
    case "$_forge_name" in GH_CONFIG_DIR | GLAB_CONFIG_DIR) continue ;; esac
    if _forge_is_credential_name "$_forge_name"; then
      # shellcheck disable=SC2086
      unset "$_forge_name"
    fi
  done <<FORGE_ENV_EOF
$(env)
FORGE_ENV_EOF
  unset _forge_line _forge_name
  # ---------------------------------------------------------------------------
  # One violation log PER JOB, named by the job index.
  #
  # The gate used to keep a single log for the whole run and have the replay step
  # read then truncate it after each job. That is what made a shard's accumulated
  # bytes land on whichever slot drained first: four CI shards each failed on their
  # FIRST test with a byte count (a 3-4 digit number of bytes, not a number of
  # calls) that test had never produced, the real offender in the shard was
  # truncated away, and the names in the report meant nothing. A count can only be
  # trusted by the job that wrote it, so the shim appends to a file named for the
  # job, and the recorder reads that file and that file alone.
  #
  # Where the logs live: `verify-loop.sh` passes its own private per-run directory
  # (the 0700 dir its EXIT trap removes, the same one every other per-job artefact
  # lives in) as $1, so there is no second cleanup path to trust. The absolute
  # FORGE_JOB_LOG_DIR override exists for the one caller that must read the records
  # AFTER that trap has fired — the attribution canary, which runs the loop as a
  # fixture and would otherwise be reading a directory that no longer exists. An
  # override moves the records, it never merges them: each job still gets its own
  # name. An absolute path only, for the same reason the out-of-band report path is:
  # a relative one resolves against whatever cwd the gate runs in and leaves records
  # in the tree.
  _forge_log_dir="${1:-$_forge_iso}"
  if [ -n "${FORGE_JOB_LOG_DIR:-}" ]; then
    case "$FORGE_JOB_LOG_DIR" in
      /*) _forge_log_dir="$FORGE_JOB_LOG_DIR" ;;
      *)
        echo "warn: verify-loop: FORGE_JOB_LOG_DIR must be an absolute path; got '${FORGE_JOB_LOG_DIR}', using the run dir" >&2
        ;;
    esac
  fi
  mkdir -p "$_forge_log_dir" 2>/dev/null || _forge_log_dir="$_forge_iso"
  # Cleared BEFORE the self-check below, not after it — the whole second half of the
  # CI failure. The self-check calls `$_forge_cli api user` through the shim it just
  # generated, and that is the gate accusing ITSELF: unless the per-job names are
  # already gone, those bytes belong to whichever job the replay charges first, and
  # a clean test fails with a byte count it never earned. Removed rather than
  # truncated, so the shape a job that never called the shim leaves behind is an
  # ABSENT file — which `forge_violations_for` reads as no record, never as zero.
  rm -f "$_forge_log_dir"/"$FORGE_JOB_LOG_PREFIX".*.violations 2>/dev/null || true
  _forge_violations=""
  _forge_shim_dir="$_forge_iso/shims"
  _forge_shim_ok=1
  # The PATH a shim searches for the REAL CLI, taken before this directory goes on
  # the front of PATH and with every temp-root entry dropped. The real CLIs are
  # system binaries, and a harness that put a refusing gh/glab earlier on PATH
  # must not be what an availability probe finds — probing a refusal makes the
  # probe fail, the self-check then calls the shims broken, no prefix is installed,
  # and the suite passes with the gate off.
  _forge_system_path=""
  _forge_rest="$PATH"
  while [ -n "$_forge_rest" ]; do
    _forge_ent="${_forge_rest%%:*}"
    if [ "$_forge_ent" = "$_forge_rest" ]; then _forge_rest=""; else _forge_rest="${_forge_rest#*:}"; fi
    case "$_forge_ent" in
      "" | "${TMPDIR:-/tmp}"* | /tmp/* | /var/tmp/*) continue ;;
    esac
    [ -d "$_forge_ent" ] || continue
    case ":$_forge_system_path:" in *":$_forge_ent:"*) continue ;; esac
    _forge_system_path="${_forge_system_path:+$_forge_system_path:}$_forge_ent"
  done
  # The names a generated shim reads are exported BEFORE the shim is written,
  # because the self-check below runs the shim for real.
  export FORGE_SHIM_SAVED_PATH="$PATH"
  export FORGE_SYSTEM_PATH="$_forge_system_path"
  # The violation log a shim appends to is deliberately NOT exported here. It is
  # per-JOB state, so it belongs to one child and is exported for the duration of
  # that one spawn (see `forge_job_log_path` and verify-pool.sh's start_job).
  # Exported at run level it would be inherited by every child equally — one shared
  # log again, which is the bug this ordering exists to remove — and the gate's own
  # self-check below would append into it. The `unset` at the top of this file
  # guarantees this run starts from no inherited log.
  unset _forge_rest _forge_ent
  # Generated rather than shipped as fixtures: the shims must be the thing the
  # running loop uses, and a checked-in copy can drift from the generator below
  # without either side failing.
  for _forge_cli in gh glab; do
    # The CLI's name and its real path are stamped in as literals at generation
    # time. Both were read from argv in the first version and both were wrong:
    # `name=$1` before a `shift` records the VERB, so the log said
    # `FORGE-CALL api user` and named nothing; and the run-time probe lookup
    # resolved through a PATH that still began with the shim's own directory, so
    # `gh --version` re-entered the shim and was logged as a violation. A stamp
    # the self-check below exercises is checkable; an in-shim lookup is not.
    _real_cli="$(_forge_resolve_cli "$_forge_system_path" "$_forge_cli")"
    cat >"$_forge_shim_dir/$_forge_cli" <<FORGE_SHIM_EOF
#!/bin/sh
# Generated by smoke-tests/lib/verify-forge-isolation.sh (#2787). Refusing
# stand-in for the forge CLI inside the offline smoke suite: an availability
# probe is answered by the real binary, anything else is recorded and refused.
# Do not edit here — edit the generator.
FORGE_CLI_NAME=$_forge_cli
FORGE_REAL_CLI=$_real_cli
case "\${1:-}" in
  --version|--help|version|-V|-h)
    # A stamp that is not executable, or that points back into a shim directory,
    # is no stamp: exec-ing it would answer a probe with a refusal, which the
    # loop would then log as a violation the test never made.
    case "\$FORGE_REAL_CLI" in
      "" | *"/verify-loop-forgeiso."*/shims/* | *"/verify-loop."*/shims/*) FORGE_REAL_CLI="" ;;
    esac
    if [ -n "\$FORGE_REAL_CLI" ] && [ ! -x "\$FORGE_REAL_CLI" ]; then FORGE_REAL_CLI=""; fi
    if [ -n "\$FORGE_REAL_CLI" ]; then exec "\$FORGE_REAL_CLI" "\$@"; fi
    # No stamp (typically a host without the CLI): a probe cannot be answered,
    # and that is reported honestly rather than answered with a refusal the
    # suite would read as a violation.
    echo "\$FORGE_CLI_NAME: offline smoke suite has no forge CLI on this host" >&2
    exit 127
    ;;
esac
if [ -n "\${FORGE_VIOLATION_LOG:-}" ]; then
  printf 'FORGE-CALL %s %s\n' "\$FORGE_CLI_NAME" "\${2:-}" >>"\$FORGE_VIOLATION_LOG" 2>/dev/null
fi
printf '%s\n' "REFUSED [verify-loop #2787]: an offline smoke test invoked the real '\$FORGE_CLI_NAME' (verb: \${2:-<none>}). The offline suite runs with no forge credential and must never reach a real repository. Inject a fake '\$FORGE_CLI_NAME' earlier on PATH, or PI_ENSEMBLE_FORGE=none." >&2
exit 97
FORGE_SHIM_EOF
    # The stamps are asserted rather than trusted. `name=$FORGE_CLI_NAME` read
    # like an assignment and silently resolved to the EMPTY environment — POSIX
    # makes an assignment preceding a command temporary — so every shim answered
    # as the empty CLI and a violation named nothing.
    if ! grep -q "^FORGE_CLI_NAME=$_forge_cli\$" "$_forge_shim_dir/$_forge_cli"; then
      echo "warn: verify-loop: the $_forge_cli shim's name stamp is wrong — a violation would name nothing" >&2
      _forge_shim_ok=0
    fi
    if ! grep -q "^FORGE_REAL_CLI=" "$_forge_shim_dir/$_forge_cli"; then
      echo "warn: verify-loop: the $_forge_cli shim has no real-path stamp line — an availability probe could not be answered" >&2
      _forge_shim_ok=0
    fi
    if ! chmod 755 "$_forge_shim_dir/$_forge_cli" 2>/dev/null; then
      echo "warn: verify-loop: could not make the $_forge_cli shim executable — a test could reach a real $_forge_cli" >&2
      _forge_shim_ok=0
      continue
    fi
    # A shim must survive its own probe before it is shipped, judged against what
    # a WORKING shim does rather than a bare exit code. A CLI the host lacks
    # honestly answers 127, and that is not a broken gate. A shim that answers a
    # probe with the refusal text IS broken: that is the recursion shape, and
    # every probe in the suite would land in the violation log. Runs AFTER the
    # chmod — a not-yet-executable shim answers 126, which is not a diagnosis.
    #
    # The probe runs with the CLI's config dir pointed at a SIBLING throwaway,
    # not the isolation dir the child gets: glab writes aliases.yml, config.yml
    # and config.lock on first run, so probing inside the isolation dir put three
    # files into the directory whose whole claim is that it is empty.
    _probe_cfg="$_forge_iso/probe-config"
    mkdir -p "$_probe_cfg" 2>/dev/null || true
    _probe_out="$(env GH_CONFIG_DIR="$_probe_cfg" GLAB_CONFIG_DIR="$_probe_cfg" "$_forge_shim_dir/$_forge_cli" --version 2>&1)"
    _probe_rc=$?
    if printf '%s' "$_probe_out" | grep -q 'REFUSED [[]verify-loop'; then
      echo "warn: verify-loop: the $_forge_cli shim refused its own '--version' probe — availability probes would fail and be logged as violations" >&2
      _forge_shim_ok=0
    elif [ "$_probe_rc" -ne 0 ] && [ "$_probe_rc" -ne 127 ]; then
      echo "warn: verify-loop: the $_forge_cli shim failed its '--version' probe with rc $_probe_rc — availability probes would fail" >&2
      _forge_shim_ok=0
    fi
    # And a non-probe must be refused: a shim that answers everything is no gate
    # at all, and the probe check alone cannot tell the two apart.
    if env GH_CONFIG_DIR="$_probe_cfg" GLAB_CONFIG_DIR="$_probe_cfg" "$_forge_shim_dir/$_forge_cli" api user >/dev/null 2>&1; then
      echo "warn: verify-loop: the $_forge_cli shim did NOT refuse '$_forge_cli api user' — it is not a gate" >&2
      _forge_shim_ok=0
    fi
    rm -rf "$_probe_cfg" 2>/dev/null || true
  done
  if [ "$_forge_shim_ok" -ne 1 ]; then
    # Half a gate is worse than an announced absence: with a missing shim the
    # violation log can only ever be written by the OTHER CLI, so a run would
    # report "no test touched a forge" for the CLI whose shim never ran.
    _forge_shim_dir=""
    _forge_violations=""
    VERIFY_FORGE_GATE_DEGRADED="a generated shim failed its own self-check"
  else
    # Cleared immediately BEFORE the prefix goes on PATH: every child spawned after
    # this line can write into the per-job logs, and from here on nothing but a test
    # may write into them.
    rm -f "$_forge_log_dir"/"$FORGE_JOB_LOG_PREFIX".*.violations 2>/dev/null || true
    export PATH="$_forge_shim_dir:$PATH"
    # MUTANT-ANCHOR: the line above is the only place the refusing shims go on PATH.
    # A copy of this file with it deleted is the degraded gate the canary runs (see
    # `degradedMutant` in lib/forge-isolation-attribution.ts), and the canary asserts
    # the RUN fails under it. The anchor names it so the mutation cannot silently
    # start matching nothing and report a verdict about the shipped file.
    # The marker a test that spawns the real headless CLI asks for before it
    # spawns anything (#2787, smoke-tests/lib/require-forge-isolation.ts). It is
    # exported HERE and nowhere else: after both shims were generated, chmod-ed
    # and actually exercised, and never on any of the degraded paths above
    # (no temp dir, no subdirs, a shim that refused its own probe or answered
    # `api user`). A test that refuses to run without it is the wanted behaviour
    # on every one of those paths, because each of them is a run in which a real
    # gh/glab is reachable.
    #
    # The value is checked for `=1`, not mere presence, so the contract is a
    # statement and not a name somebody could set to an empty string.
    export VERIFY_LOOP_FORGE_ISOLATED=1
  fi
fi
unset _forge_cli _forge_iso_err _forge_shim_ok _forge_system_path _real_cli _probe_cfg _probe_out _probe_rc

# ---------------------------------------------------------------------------
# The record half: where a job's violation log lives, how its count is read back,
# and the contract that an ABSENT record is not a zero. Sourced here (and only
# here) so the two halves stay one gate; split along the §12 line cap the way
# #2449 split the timing ceiling out of the timing record.
. "$(dirname "${BASH_SOURCE[0]}")/verify-forge-records.sh"

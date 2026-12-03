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

# The pool names each job's log through `forge_job_log_path`, and it does so inside
# a COMMAND SUBSTITUTION (`JOB_VLOG+=("$(forge_job_log_path "$n")")`), so a value
# that function computes dies with the subshell. The recorder has to be able to
# re-derive the same name from state the PARENT still holds, which is why the log
# DIRECTORY is echoed out to this variable at the point it is chosen. It is a name,
# not a decision: the per-job shape comes from the job index, and no value here can
# make two jobs share one log.
FORGE_JOB_LOG_DIR_RESOLVED=""

# The armed violation log is the child's own business: `verify-pool.sh` exports
# `FORGE_VIOLATION_LOG` inside the job's subshell, so only that child — and nothing
# inherited by the caller — sees the name. This half deliberately keeps no copy of
# it. A reader outside the run that wants the name derives it the way the pool does,
# from `FORGE_JOB_LOG_DIR_RESOLVED`, `FORGE_JOB_LOG_PREFIX` and the job index, which
# is what `forge_job_log_path` exists to do.

# Whether this run's jobs were asked to SYNCHRONISE with the caller that started
# them. The attribution rig sets `VERIFY_FORGE_CALLER_SYNC` to make an innocent
# job and an offending job overlap, and when a job waits on its caller it is being
# observed: the recorder then keeps that job's log instead of removing it, so the
# observer can read what the shim recorded. Without this, a job that blocked on the
# sync had already had its log deleted by the time the rig looked for it, and an
# empty file read as "this job called nothing" — a silent pass that the rig's own
# bytes could have contradicted. Absent the sync, the log is removed as usual: the
# per-job clear is the shipped behaviour and nothing here relaxes it.
FORGE_JOB_KEEPS_LOG=""

# The kept-logs flag below is derived from this run's own argv, so the half is
# loaded from no inherited statement about a directory somebody else chose.
unset FORGE_JOB_LOG_DIR_KEPT

# The per-job log directory follows the same rule as the marker and the violation
# log (#2787), and it is the one that cost a CI run its meaning. The override below
# moves this run's per-job logs out of the run dir so a caller that reads them
# AFTER the EXIT trap can. Read from the AMBIENT environment and never cleared, a
# test that runs the loop as a fixture — the attribution canary, which spawns
# `runLoop` for every case — inherited the OUTER run's directory and wrote its
# nested jobs' records there: the outer run then read back logs its own children
# never wrote, and the inner run's records were read by whoever got there first.
# An inherited directory is a location this run did not choose, which is the same
# class of thing the marker and the log are unset for.
unset FORGE_JOB_LOG_DIR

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
# Unset first: this is a knob for the canary that runs the loop as a fixture, and an
# inherited spelling would place a job's log in a directory nobody chose for this run.
unset FORGE_JOB_LOG_PREFIX
FORGE_JOB_LOG_PREFIX="${FORGE_JOB_LOG_PREFIX:-violations}"
case "$FORGE_JOB_LOG_PREFIX" in
  "" | */* | .* | *" "*)
    if [ -n "${FORGE_JOB_LOG_PREFIX:-}" ]; then
      echo "warn: verify-loop: FORGE_JOB_LOG_PREFIX must be a plain file name; got '${FORGE_JOB_LOG_PREFIX}', using 'violations'" >&2
    fi
    FORGE_JOB_LOG_PREFIX="violations"
    ;;
esac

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
  # override exists for the one caller that must read the records AFTER that trap
  # has fired — the attribution canary, which runs the loop as a fixture and would
  # otherwise be reading a directory that no longer exists. It arrives as $3 from
  # the loop's own `--job-log-dir <path>` flag and is NEVER read from the
  # environment: an environment value is inherited by the nested runs a fixture
  # spawns, so every canary case would have shared one directory and judged the
  # shipped default placement under concurrency against a location only the outer
  # run chose. An override moves the records, it never merges them: each job still
  # gets its own name. An absolute path only, for the same reason the out-of-band
  # report path is: a relative one resolves against whatever cwd the gate runs in
  # and leaves records in the tree.
  _forge_log_dir="${1:-$_forge_iso}"
  # $2, not $3: this half is sourced as
  # `verify-forge-isolation.sh "$RUN_DIR" "$(forge_parse_job_log_dir "$@")"`, so the
  # run dir is $1 and the override is $2. Reading $3 made the override unreachable —
  # every run silently kept the run-dir default, `FORGE_JOB_LOG_DIR_KEPT` stayed
  # unset, and the recorder deleted the very logs the attribution canary reads after
  # the run dir is gone. The canary then saw an empty log for a job that had called
  # the shim and reported "this job named no call": a green run describing a gate
  # that had thrown away its own evidence.
  _forge_named_log_dir="${2:-}"
  if [ -n "$_forge_named_log_dir" ]; then
    case "$_forge_named_log_dir" in
      /*) _forge_log_dir="$_forge_named_log_dir"
        # The recorder reads this to decide whether to LEAVE the job's log in place
        # after counting it. Derived here, from this run's own argv, and unset at
        # the top of this file with every other piece of this run's state — so it
        # can only ever mean "THIS run was given a directory to write to".
        export FORGE_JOB_LOG_DIR_KEPT="$_forge_named_log_dir" ;;
      *)
        echo "warn: verify-loop: --job-log-dir must be an absolute path; got '$_forge_named_log_dir', using the run dir" >&2
        ;;
    esac
  fi
  mkdir -p "$_forge_log_dir" 2>/dev/null || _forge_log_dir="$_forge_iso"
  FORGE_JOB_LOG_DIR_RESOLVED="$_forge_log_dir"
  # Both halves of the name a reader outside this process needs, exported so the
  # attribution canary can reconstruct the child's log path after the run dir — and
  # with it every record the loop wrote — is gone. Prefix and directory together, by
  # job index, are the whole name; nothing outside can change the per-job shape.
  # A job whose shim was armed is a job the caller can be asked about, so the run
  # states the two facts an outside reader needs and cannot derive for itself: which
  # file the armed child writes, and whether this run was asked to hold a job open on
  # its caller (which is what makes the log readable after the run, rather than gone
  # with the run dir). Both are derived here, from this run's own argv and its own
  # sync request, and both are unset at the top of this file — an inherited value is
  # not evidence that this run armed or synchronised anything.
  FORGE_JOB_KEEPS_LOG="${VERIFY_FORGE_CALLER_SYNC:-}"
  # The rig's handshake files are the observable form of the same request: a fixture
  # that reaches for the go-ahead file is a fixture somebody is watching, so a run
  # carrying either half of the handshake keeps its logs. Written as an if, not a
  # `a || b && c` chain — that chain sets the flag when the FIRST test passes and the
  # second is skipped, which is not the condition anyone reading it would expect.
  if [ -z "$FORGE_JOB_KEEPS_LOG" ] && [ -n "${VERIFY_FORGE_CALLER_SYNC_DIR:-}" ]; then
    FORGE_JOB_KEEPS_LOG=1
  fi
  export FORGE_JOB_KEEPS_LOG
  export FORGE_JOB_LOG_DIR_RESOLVED FORGE_JOB_LOG_PREFIX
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
  # The shims themselves — generation, stamps, and each shim's own self-check — are
  # their own half, sourced here because the state it needs is this file's.
  . "$(dirname "${BASH_SOURCE[0]}")/verify-forge-shims.sh"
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

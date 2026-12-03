#!/usr/bin/env bash
# Issue #2787 — the classifier the refusing forge shims call, and the one rule it
# rests on: **classification decides the NAME of a record, never what executes.**
#
# Why this half is its own file: the shim half that generates the two refusing CLIs
# sits under the AGENTS.md §12 line cap and owns generation, the stamps and the
# self-check. The rule that labels a call is a different question with its own
# contract — it must agree with the record half about the tokens the log carries —
# so it lives here and is dot-sourced by both. The same seam #2449 took when the
# timing ceiling came out of verify-timing.sh.
#
# What CI proved (run 47152802003, on this repo's own offline suite): 110 test files
# were flagged `FORGE-CALL` on calls that could not post anything — `gh issue view`
# in 58 files, `gh pr list` in 23, the REST form of `gh api` in about 25, and `glab`
# never once. The suite passed anyway, because the shim refuses everything; the gate
# simply could not tell a read from a write, so a green run said nothing about which
# boundary had been touched and a red one named 110 offenders nobody had written.
#
# Why an allow-list and not a deny-list: an allow-list puts every shape nobody
# vouched for — `gh frob`, `gh repo delete`, a new verb a future CLI ships — in the
# FAILING column, which is the only direction a gate can fail safely. A deny-list
# would put the same shape in the safe column by default and the first `gh` release
# that adds a write verb would be silently excused.
#
# The rules, and the reason each is drawn where it is:
#
#   * Only `gh` and `glab` are classifiable at all. Any other argv is a write, so a
#     typo in the CLI name never lands in the safe column.
#   * A bare `run`, `release` or `label` needs no verb: a run is a log and an
#     artifact, a release list and a label list are listings. They are still
#     refused — the classification is a label, not a licence.
#   * For every other family the verb sits in its OWN positional slot, so
#     `gh issue view` reads and `gh pr create` does not. An earlier draft matched a
#     verb anywhere in the argv and classified `gh pr create --body … view …` as a
#     read. `gh api` is the exception the second branch below handles, and the
#     reason it needs one: `api` takes the HTTP path as its own argument, so
#     `gh api repos/o/r/issues/1` IS a read even though `view|list` never appears.
#   * `api` is read only as a bare path fetch. One `-X`/`--method`/`-f`/`-F`/
#     `--field`/`--raw-field`/`--input` makes the same path a POST, PATCH or DELETE
#     with a body, so one such token classifies the whole call as a write — checked
#     across every remaining argument, because `gh api path -f body=x` puts the flag
#     after the path.
#   * `graphql` is a write outright: it carries an arbitrary mutation in its payload
#     and no positional argument would reveal it.
#   * `user` is a write outright. It is a read in truth, and that is exactly why it
#     stays a failing shape: the gate's own self-check probes `api user` and expects
#     the refusal, and that probe is the only evidence a generated shim is a gate at
#     all. Excuse it and the check becomes a call nobody counts, which passes for
#     any shim, including one that serves.
#
# Sourced, never executed: no `set -u` here (verify-loop.sh sets it), no side
# effects, and no dependency on any other gate name.

# The two tokens a job's log lines begin with. The record half counts one of them
# and tallies the other; both read these names rather than re-spelling them, which
# is the only reason the two files can drift apart without a test noticing.
FORGE_READ_TOKEN="FORGE-READ"
FORGE_CALL_TOKEN="FORGE-CALL"

# True when the given argv is a call that CANNOT change anything on the forge.
# False for anything else, including anything this file has never heard of.
#
# `$1` is the CLI name (the shim's own stamp, so a generated `gh` cannot answer for
# `glab`), and the rest is the argv after it. Bash 3.2 safe: no arrays, no regex.
_forge_argv_is_read() {
  case "$1" in gh | glab) ;; *) return 1 ;; esac
  shift
  case "${1:-}" in "" | -*) return 1 ;; esac
  # A bare `gh` or `gh --help` reaching this point is not a shape anyone vouched
  # for; it is refused and counted, which is what an unrecognised shape always does.
  [ "$#" -ge 2 ] || return 1
  case "$1" in
    run | release | label) return 0 ;;
  esac
  # `api` takes the HTTP METHOD as an argument rather than a verb, so the read
  # family is decided by what follows it — see the branch below. It is handled here,
  # before the verb test, because `gh api repos/o/r/issues/1` names no
  # `view|list|checks|status|diff` at all and would otherwise be refused as an
  # unknown shape. A bare `api` with no path is the CLI's help and stays a write.
  if [ "$1" = "api" ]; then
    case "${2:-}" in "" | -*) return 1 ;; esac
    # The flags that turn a path fetch into a mutation, and the two paths this gate
    # refuses by name. Checked across EVERY remaining argument, because
    # `gh api path -f body=x` puts the flag after the path — a positional-only check
    # classified exactly the write this gate exists to stop as a read.
    shift
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -X | --method | -f | -F | --field | --raw-field | --input | graphql | user)
          return 1
          ;;
      esac
      shift
    done
    return 0
  fi
  case "$2" in
    view | list | checks | status | diff) ;;
    *) return 1 ;;
  esac
  return 0
}

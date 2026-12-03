#!/usr/bin/env bash
# verify-forge-shims.sh — the refusing forge CLIs the offline suite runs against,
# generated and self-checked here (#2787).
#
# Dot-sourced by verify-forge-isolation.sh, its only caller, from inside that
# file's armed branch: by the time this runs the isolation dir, its config dirs and
# its per-job log directory exist, and `FORGE_SHIM_SAVED_PATH` /
# `FORGE_SYSTEM_PATH` are exported. This file writes the shims, stamps each with
# the CLI name and the REAL CLI path, exercises each shim against its own probe, and
# reports a broken shim by clearing `_forge_shim_dir` and setting
# `VERIFY_FORGE_GATE_DEGRADED` — the caller decides what a degraded gate means. It
# never puts the shim dir on PATH: that is the arming half's single act, and the
# canary mutates exactly that line. Split from the arming half along the §12 line
# cap the way #2449 split the timing ceiling out of the timing record.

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

# Dot-sourced, not merely read as text: the classifier is a shell function, and
# sourcing it here lets the self-check below reason about the same rule the generated
# shim runs. `_forge_classify` is the path the GENERATED shim dot-sources at run time,
# derived from BASH_SOURCE — this file's own directory — so a generated shim always
# reads the classifier that shipped beside it, never one an outer run's environment
# happened to name.
. "$(dirname "${BASH_SOURCE[0]}")/verify-forge-classify.sh"
_forge_classify="$(dirname "${BASH_SOURCE[0]}")/verify-forge-classify.sh"
if ! command -v _forge_argv_is_read >/dev/null 2>&1; then
  echo "warn: verify-loop: the forge classifier half defines no _forge_argv_is_read — no call would be classified" >&2
  _forge_shim_ok=0
fi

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
  # Every `$` the GENERATED shim needs at run time is escaped for the heredoc below.
  # The classifier is the only call site that takes the SHIM's OWN argv — `"$@"" —
  # and an unescaped `$@` is expanded by the generating shell, which is running no
  # test's argv, so the generated shim would receive a fragment of the loop's own
  # command line and classify the wrong thing (or, with the escape missing on the
  # closing quote, not parse at all: bash then reports a syntax error at the `cat`
  # line and the two shims land half-written). Every other `$` in this heredoc is
  # escaped for the same reason; the pair of `grep -q` stamp checks below is what
  # catches the class of mistake, and both are checked rather than trusted.
  cat >"$_forge_shim_dir/$_forge_cli" <<FORGE_SHIM_EOF
#!/bin/sh
# Generated by smoke-tests/lib/verify-forge-isolation.sh (#2787). Refusing
# stand-in for the forge CLI inside the offline smoke suite: an availability
# probe is answered by the real binary, anything else is recorded and refused.
# Do not edit here — edit the generator.
FORGE_CLI_NAME=$_forge_cli
FORGE_REAL_CLI=$_real_cli
FORGE_CLASSIFY=$_forge_classify
# The classifier half is dot-sourced by the generated shim because a generated file
# cannot inherit a function from the shell that wrote it. The fallback definition is
# the FAIL-CLOSED side of that dot-source: a shim whose classifier could not be read
# classifies NOTHING as a read, so every call it makes is counted — the shape the
# gate had before classification existed, which is a loud gate rather than a quiet
# one. FORGE_CLASSIFY is stamped from this file's own directory, never from an
# inherited name: a shim must read the rule that shipped beside it.
#
# The classifier file ships ONLY function definitions and assignments — no case
# statement, no short-circuit operator — because this line is the one place the
# generated shim sources a file, and a sourced file is parsed by the same /bin/sh that
# runs the shim: a brace on the wrong line inside it would fail here and every call
# would silently take the fail-closed fallback. The self-check below calls a read
# shape through the generated shim and requires the FORGE-READ token in the log,
# which is what makes that failure a named one rather than a quiet reversion to
# counting everything.
#
# No backtick anywhere in this comment block, and that is a rule, not a style choice:
# a backtick in the body of this heredoc opens a command substitution, which ate the
# whole generated file (the loop died at the cat line and installed half-written
# shims). Prose between the heredoc delimiters is backtick-free.
. "\$FORGE_CLASSIFY" 2>/dev/null || _forge_argv_is_read() { return 1; }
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
FORGE_KIND=CALL
# The classifier is the ONLY thing that decides which token a call is recorded
# under, and both branches below REFUSE: a call it calls a READ exits 97 with the
# same message as one it calls a WRITE. Classification is a label on the log, never
# a licence to run, and the canary holds that property (case 15 checks every read
# shape came back 97 and nothing reached the harness shim standing behind this one).
# MUTANT-ANCHOR: the line below is the one place a call's kind is decided. A copy of
# this file with the short-circuit operator on it flipped to its opposite is the
# everything-is-a-read mutant the canary runs (shimMutant in
# lib/forge-isolation-classification-rig.ts), and the write fixtures are observed
# failing on it. Keep it on one line, so the anchor cannot silently stop matching and
# report a verdict about the shipped file instead.
_forge_argv_is_read "\$FORGE_CLI_NAME" "\$@" && FORGE_KIND=READ
if [ -n "\${FORGE_VIOLATION_LOG:-}" ]; then
printf 'FORGE-%s %s %s\n' "\$FORGE_KIND" "\$FORGE_CLI_NAME" "\$*" >>"\$FORGE_VIOLATION_LOG" 2>/dev/null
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
  # The classifier is exercised through the GENERATED shim, not beside it. A shim
  # whose dot-source line silently failed still refuses everything and still counts
  # everything, which is safe but silent: the note line would then never print and a
  # reader would conclude no offline test touched a forge. So one read shape is
  # called here, against a log of the self-check's OWN (which the armed per-job names
  # are already cleared from), and its line must read FORGE-READ. `api user` above
  # proves the write branch; this proves the read branch, and the pair is what makes
  # the classification observable rather than assumed.
  _kind_probe_log="$_forge_iso/kind-probe.log"
  rm -f "$_kind_probe_log" 2>/dev/null || true
  env GH_CONFIG_DIR="$_probe_cfg" GLAB_CONFIG_DIR="$_probe_cfg" FORGE_VIOLATION_LOG="$_kind_probe_log" \
    "$_forge_shim_dir/$_forge_cli" issue view 1 >/dev/null 2>&1
  if ! grep -q "^$FORGE_READ_TOKEN $_forge_cli " "$_kind_probe_log" 2>/dev/null; then
    echo "warn: verify-loop: the $_forge_cli shim did not record a read shape as $FORGE_READ_TOKEN — the classifier is not wired in, so every refused call would be counted as a violation" >&2
    _forge_shim_ok=0
  fi
  # …and the SAME shim must still record `api user` as a violation, so the read
  # branch cannot be the only branch that works: a shim that logged everything as a
  # read would pass the check above and disarm the gate.
  rm -f "$_kind_probe_log" 2>/dev/null || true
  env GH_CONFIG_DIR="$_probe_cfg" GLAB_CONFIG_DIR="$_probe_cfg" FORGE_VIOLATION_LOG="$_kind_probe_log" \
    "$_forge_shim_dir/$_forge_cli" pr create --title x >/dev/null 2>&1
  if ! grep -q "^$FORGE_CALL_TOKEN $_forge_cli " "$_kind_probe_log" 2>/dev/null; then
    echo "warn: verify-loop: the $_forge_cli shim did not record 'pr create' as $FORGE_CALL_TOKEN — a write would go uncounted" >&2
    _forge_shim_ok=0
  fi
  rm -f "$_kind_probe_log" 2>/dev/null || true
  rm -rf "$_probe_cfg" 2>/dev/null || true
done

#!/usr/bin/env bash
# Issue #2787 — the verdict for a forge gate that armed nothing.
#
# `verify-forge-isolation.sh` warns on stderr when it could not arm itself (no temp
# dir, a generated shim that failed its own self-check) and exports the reason in
# `VERIFY_FORGE_GATE_DEGRADED`. A warning alone was the bug: the offline suite
# finished green with a real, logged-in `gh` reachable to every test child. This half
# turns that warning into a named failure of the run.
#
# Split out of `verify-loop.sh` along the AGENTS.md §12 line cap, the way #2449 split
# the timing ceiling out of the timing record. One contract is shared with the
# sourcing file and cannot be moved: it is called AFTER the pool's replay loop and
# BEFORE `report_results`, and it appends to the replay's own `names` and
# `_extra_captures` arrays — the same two globals the summary reads. Anything that
# reads those names from this function needs the same visibility, which is why it is
# sourced rather than run.

# A degraded forge gate fails the RUN, in the shape every other verdict of this kind
# takes: one named pseudo-test failure appended to `names`, exactly the way #2449's
# timing-ceiling offender does (`emit_ceiling_verdict`, in verify-timing.sh). That is
# the seam the system already has for "a file that PASSED still fails the run": the
# summary, the `P:/F:` tally and the out-of-band report all read `names`, so the
# degradation cannot be reported as a pass by any consumer, and the empty capture
# pairs with the digest branch and the #827 echo like any other non-assertion failure.
#
# Why the verdict and not an `exit 2` at the source line: an exit there throws away
# the finished run — the same objection verify-loop.sh records against the old
# `|| exit 2` in the capture copy — and a suite whose verdict nobody earned is the
# unattributable shape, not the fail-closed one. The gate is armed before any test
# runs, so the degradation is known here without waiting on anything, and naming it
# in the verdict says both "the gate was off" and "here is what the tests did".
#
# Deliberately called BEFORE the `no tests ran` check: an argument list of nothing but
# live tests is refused (exit 3) whether or not the gate armed, and a run that
# collected nothing has no verdict to fail closed about.
#
# The warn line from the isolation half is kept verbatim: this adds the verdict, it
# does not replace the diagnosis.
forge_gate_verdict() {
  [ -n "${VERIFY_FORGE_GATE_DEGRADED:-}" ] || return 0
  echo "✗ FORGE-GATE: forge isolation was not armed (${VERIFY_FORGE_GATE_DEGRADED}) — the offline suite must not report a pass with a real gh/glab reachable"
  names+=("<forge-gate-degraded: ${VERIFY_FORGE_GATE_DEGRADED}>")
  _extra_captures+=("")
  return 0
}

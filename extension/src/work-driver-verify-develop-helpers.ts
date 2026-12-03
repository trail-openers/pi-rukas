/**
 * work-driver-verify-develop-helpers — exec-error formatting and verify-cmd
 * gate plumbing for the develop-step outcome check.
 *
 * Extracted from work-driver-verify-develop.ts (file-size cap, AGENTS.md §12):
 * the bounded wall-clock timeout, the exec-error formatter with its
 * attribution-aware output tail (#723), the scope-path normaliser, and the
 * skip-ratchet test-delete tolerance. Import chain:
 * work-driver-verify-develop.ts → this file → work-driver-exec-error.ts
 * (acyclic).
 */

import { OVERFLOW_HEAD_BYTES, OVERFLOW_TAIL_BYTES } from "./exec-tree.ts";
import { trace } from "./trace.ts";
import { isBuildResidueFailure } from "./work-driver-dirty-root-classify.ts";
import {
  extractAttributedTail,
  hostExhaustionFailure,
  isHostExhaustionFailure,
  isHostForkExhaustion,
  pidLimitSnapshot,
} from "./work-driver-exec-error.ts";
import {
  type HangProcess,
  NO_TREE_CAPTURED,
  deepestCommands,
  extractRunningTests,
  gateHangClause,
} from "./work-driver-gate-hang.ts";
import { isToolchainUnsoundFailure } from "./work-driver-toolchain-canary.ts";
import { VERIFY_SUITE_TIMEOUT_ENV, verifyTimeoutMs } from "./work-driver-verify-budget.ts";
import { isVerifyEnvFaultFailure } from "./work-driver-verify-env-fault.ts";

/**
 * PR17 — bounded wall-clock for the verify command.
 *
 * #1509 moved the resolution into `work-driver-verify-budget.ts`; this is a
 * plain re-export of that reader, so the 11 call sites that take the
 * develop-tier bound (the skip ratchet's `git diff -U0`, comment retention,
 * the lens / adversarial comment checks, the checkpoint typecheck, and the
 * verify gate's own exec sites) all read the SAME resolver the tier bounds do.
 * A second implementation here is the drift the #1509 spec names as the hazard.
 */
export { verifyTimeoutMs };

/**
 * #1415 — the bound a develop-pass gate verdict is recorded under, read ONCE
 * per pass.
 *
 * The value is part of the reuse key (`work-driver-verify-gate-reuse.ts`), not
 * merely a parameter a run happens to receive: a verdict reached in 9 minutes
 * under a 10-minute bound says nothing about the same tree under a 2-minute
 * bound, so the operator who tightens `PI_ENSEMBLE_VERIFY_TIMEOUT_MS` gets the
 * gate back with no stale record to invalidate. Reading it once per pass —
 * rather than at each of the several `verifyTimeoutMs()` calls a pass makes —
 * is what keeps the record's bound identical to the bound every run in that
 * pass actually got; a re-read between the run and the record could otherwise
 * store a bound no command ever ran under.
 */
export function verifyPassTimeoutMs(): number {
  return verifyTimeoutMs();
}

/** Leads a failure string for a verify run killed at its bound (#1324). */
export const VERIFY_TIMEOUT_LABEL = "[verify-timeout]";

/**
 * #2799 — leads a failure string for a verify run whose OUTPUT passed the
 * executor's bound. Its own label, and not the timeout one, because the two
 * describe different things and the operator's fix is different: raising a
 * time knob for a run that printed too much changes nothing, and reading a
 * chatty suite as a hung one sends the operator looking for a stall that never
 * happened.
 */
export const VERIFY_OUTPUT_OVERFLOW_LABEL = "[verify-output-overflow]";

/**
 * #2799 — the failure string for a run that wrote more than the executor would
 * keep. Names the stream and the byte limit, because those are the two facts
 * the operator can act on (make the gate quieter, or bound the run elsewhere),
 * and says plainly that what is shown is a head and a tail — the middle was
 * never seen, so the run reached no verdict about the code.
 */
export function verifyOutputOverflowFailure(
  cmd: string,
  where: string,
  stream: string,
  maxBufferBytes: number,
): string {
  return `${VERIFY_OUTPUT_OVERFLOW_LABEL} verify command \`${cmd}\` wrote more than the ${byteText(maxBufferBytes)} output bound allows on ${stream} ${where} — the output was truncated to its head and tail, so the run reached no verdict about the code; raising a time bound will not help, the run was never stopped by the clock`;
}

/** A byte count as a person reads it: whole MiB, else KiB, else bytes. */
function byteText(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / 1024 / 1024} MiB`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KiB`;
  return `${bytes} bytes`;
}

/**
 * #2799 — the byte ceiling the develop verify gate and the product-smoke gate
 * run under, and the number their overflow sentence names. One home, so the
 * bound a run got and the sentence reporting it crossed cannot disagree; it is
 * the executor's own head-plus-tail retention, which is what a drained run can
 * hold and still name its bound truthfully.
 */
export const VERIFY_GATE_MAX_BUFFER = OVERFLOW_HEAD_BYTES + OVERFLOW_TAIL_BYTES;

/**
 * The note every caller appends when the evidence window was not anchored, and
 * the trace below skips when the window already carries one of its own.
 *
 * Exported `as const` and used at EVERY site that composes it
 * (`work-driver-integrate-verify.ts`, `work-driver-consolidated-verify.ts` and
 * here): the trace-suppression check matches this string FULLY, and a site that
 * re-typed it slightly differently would silence the trace for a run that was
 * never declared unattributed — or fail to silence it twice over. One literal is
 * the only way the writer and the reader cannot disagree.
 *
 * Matched in FULL, not on the bare word `unattributed`: that word also occurs in
 * prose that says nothing about attribution (a gate output discussing an
 * unattributed failure), and a match there would silence the trace for a run
 * that was never declared unattributed.
 */
export const UNATTRIBUTED_NOTE = "(unattributed — best-effort tail)" as const;

/** The bound as a person reads it: whole minutes, else seconds. */
export function boundText(ms: number): string {
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000}-min` : `${Math.round(ms / 1000)}s`;
}

/**
 * #1324 — the failure string for a verify run killed at its bound. A killed
 * run reached no verdict, so the string names the bound and the knob, never
 * an assertion about the code. `where` completes "exceeded its bound <where>".
 *
 * #1427 — `hang` is what the gate observed about the run it killed: the test
 * names the runner had flagged, the gate's own process tree, and the tail of
 * its output. It is appended as a clause, so the headline still leads with the
 * bound (the `verify-timeout:<step>` cap router and the handoff explainer key on
 * that text), and the operator sees "hung in test X, N process(es) still
 * alive" where earlier cycles could only say "slow".
 *
 * `where` is a string the CALLER composed, so it is the one place a hang report
 * can be attached without threading a structured argument through every gate
 * seam's call site: each site appends the report to its own `where`.
 */
export function verifyTimeoutFailure(
  cmd: string,
  where: string,
  timeoutMs: number,
  // #1509 — the knob defaults to the SUITE tier's, because every existing
  // caller that reaches this function is bounding the full verify command or
  // the consolidated run of it. A fast- or smoke-tier kill names its own knob
  // via the explicit argument; guessing the tier from the command string is
  // the `withFastTier` `cmd !== fullCmd` hazard this avoids.
  knob = VERIFY_SUITE_TIMEOUT_ENV,
): string {
  return `${VERIFY_TIMEOUT_LABEL} verify command \`${cmd}\` exceeded its ${boundText(timeoutMs)} timeout ${where} — the run was killed at the bound (${knob}), so it reached no verdict about the code`;
}

/**
 * #1427 round 3 — a timeout failure string that ALSO says what hung.
 *
 * The clause goes at the END, after the #1324 sentence, and that position is
 * load-bearing rather than stylistic. `boundFailure`
 * (`work-develop-cap-evidence.ts`) bounds each failure to 800 chars by keeping
 * its TAIL (`extractAttributedTail` → `trimmed.slice(-maxLen)` when there is no
 * `FAILED:` marker, and a timeout string has none). A hang clause spliced into
 * the middle of the sentence therefore pushed the `[verify-timeout]` headline
 * past the 800-char cut in exactly the case the clause exists for — a fan-out
 * whose ten long test names make the clause wide — and the capped failure then
 * read as an ordinary verify failure: `verifyCapFor` keys the
 * `verify-timeout:<step>` cap on that marker, so a killed run was routed to
 * `verify-failed:develop` and the handoff told the operator to look at the diff
 * for a run that reached no verdict at all. Appended last, the marker is always
 * inside the kept tail and the names are what gets clipped — which is the
 * correct trade: the cap is what makes the cycle legible, the names are a bonus.
 */
export function verifyHangFailure(
  cmd: string,
  where: string,
  timeoutMs: number,
  run?: KilledGateRun,
  knob = VERIFY_SUITE_TIMEOUT_ENV,
): string {
  const base = verifyTimeoutFailure(cmd, where, timeoutMs, knob);
  if (run === undefined) return base;
  return `${base} — ${hangClauseFor(run)}`;
}

/** The clause half of {@link verifyHangFailure}, composed in one place so the
 *  failure string and the written report cannot describe the kill differently.
 *
 *  #1427 round 4 — this function NEVER walks. The caller captures the tree once,
 *  in the window between the executor's kill and its settle, and hands it in; a
 *  run with no captured tree says so (`no tree was captured`) rather than
 *  forking `ps` on a group that the kill has usually already reaped. A live walk
 *  here was a second snapshot of a dead group — different from the one the
 *  written report describes — paid for on the failure path of a cycle that has
 *  already run out of time. */
function hangClauseFor(run: KilledGateRun): string {
  const processes = run.tree?.processes ?? [];
  // #1427 round 4 — with no rows there is nothing to count, and the clause's
  // second half carries the reason instead: a walk that collected nothing
  // reports why it collected nothing, and a caller that captured nothing at all
  // says `no tree was captured`. Rendering `N process(es) still alive` over an
  // empty snapshot would claim a live count of zero — the exact false positive
  // this clause is not allowed to make.
  const treeUnavailable =
    run.tree === undefined
      ? NO_TREE_CAPTURED
      : (run.tree.treeUnavailable ?? "the walk collected no process rows");
  return gateHangClause({
    runningTests: extractRunningTests(run.output),
    cmd: run.cmd,
    cwd: run.cwd,
    timeoutMs: run.timeoutMs,
    processes,
    // The processes deeper in the group are the point of the clause in a
    // failure string: the test name says what hung, the command lines say what
    // was holding on (in the measured case, a `git remote-http` orphaned by the
    // test's own already-killed `git pull`). Bounded: two rows, each already
    // bounded, and the name list itself is bounded by `gateHangClause`, so the
    // clause cannot outgrow the window that has to carry the headline.
    ...(processes.length > 0 ? { detail: deepestCommands(processes) } : {}),
    ...(processes.length === 0 ? { treeUnavailable } : {}),
  });
}

/**
 * #1427 — the single hang-report gate for every gate seam: a run gets a report
 * ONLY when the wall clock killed it. `killed` alone is not enough — a run that
 * overflowed `maxBuffer` is killed too, and reporting one as a hang tells the
 * operator the gate stalled when it actually printed too much.
 *
 * `timedOutKill` is the field `execTree` stamps; a test fake or a rethrown
 * fast-tier error that predates it is accepted on the documented shape
 * (`killed` with no `overflow`), which is what those fakes have always carried.
 */
export function isTimedOutKill(e: {
  killed?: boolean;
  timedOutKill?: boolean;
  overflow?: string;
}): boolean {
  if (e.overflow !== undefined) return false;
  if (e.timedOutKill !== undefined) return e.timedOutKill === true;
  return e.killed === true;
}

/**
 * What a gate seam knows about the run it killed, to build a hang report from.
 *
 * #1427 round 4 — `treePid` and `walk` are GONE from this shape. A caller either
 * hands in the tree it captured in its own `catch`, or hands in nothing and the
 * clause says no tree was captured. There is deliberately no way to ask this
 * module to walk: the seam that killed the run is the only place with a chance of
 * seeing the group alive, and a second walk from here is a second, later, worse
 * snapshot of the same kill.
 */
export interface KilledGateRun {
  /** The killed run's combined stdout+stderr (the source of the slow-test lines). */
  output: string;
  /** The killed run's own command — the fast tier's when that is what hung. */
  cmd: string;
  cwd: string;
  timeoutMs: number;
  /**
   * The tree the caller walked at the kill — the ONLY source of process rows for
   * a clause. Absent = the clause reports that nothing was captured.
   */
  tree?: { processes: HangProcess[]; treeUnavailable?: string };
}

export function isVerifyTimeoutFailure(failure: string): boolean {
  return failure.includes(VERIFY_TIMEOUT_LABEL);
}

/** #2799 — a failure string for a run that overflowed its output bound. */
export function isVerifyOutputOverflowFailure(failure: string): boolean {
  return failure.includes(VERIFY_OUTPUT_OVERFLOW_LABEL);
}

/**
 * #1324/#1349 — the cap for a failed verify gate. `verify-failed:<step>`
 * means the gate ran and judged the code; the others reached no verdict:
 *
 *   - `verify-env:<step>` — every failure is the system refusing to start a
 *     process or a run killed at its bound, and at least one is the former;
 *   - `verify-timeout:<step>` — every failure is a run killed at its bound;
 *   - `verify-baseline-red:<step>` — `baselineRedOnly`: the base-commit probe
 *     confirmed the verify command fails without the change, and its failures
 *     are the only ones (the caller decides; see verifyDevelopOutcome);
 *   - `verify-env:<step>` also covers #1421's residue decline (`buildResidueOnly`
 *     from the consolidated gate, reported STRUCTURALLY, never matched out of
 *     the failure prose): the gate declined to mutate a root holding untracked,
 *     git-ignored build output (cargo's `target/`, a bundler's `dist/`), so
 *     nothing about the change was judged. An environment refusal, like the
 *     fork failure beside it.
 *
 *   - `toolchain-unsound` — #1879, and it is NOT a per-step template: the
 *     compiler itself was proven unsound by the canary, so no verdict on the
 *     code exists at this step or any other. It leads the whole function
 *     because a canary failure is the gate's ONLY failure string when it fires
 *     (the tier never runs), and because the operator's action — reinstall the
 *     dependencies — is different from every cap below.
 *
 *   - `verify-env:<step>`, a THIRD refusal beside the two above (#2679): every
 *     collected module of the consolidated run died on the same import error
 *     and no test row failed, so the project's command judged nothing — its
 *     executables resolved outside any environment the cycle owns. Its label
 *     (`VERIFY_ENV_FAULT_LABEL`) is emitted structurally by the reporter, and
 *     the arm below sits with the other no-verdict checks for the same reason
 *     the residue branch does: one real failure among them is a code failure
 *     and the cap stays `verify-failed`.
 *
 * One real failure among them is a code failure, so the cap stays verify-failed.
 * The residue branch sits INSIDE the every-no-verdict guard for that reason:
 * a timeout beside a residue decline is still a run that reached no verdict,
 * so it routes `verify-timeout:<step>` — never `verify-failed` (the adversarial
 * round-1 finding: a separate early `every(isBuildResidueFailure)` return made
 * `[timeout] + [residue]` read as a code verdict).
 */
export function verifyCapFor<S extends string>(
  step: S,
  failures: readonly string[],
  baselineRedOnly = false,
  buildResidueOnly = false,
):
  | `verify-failed:${S}`
  | `verify-timeout:${S}`
  | `verify-env:${S}`
  | `verify-baseline-red:${S}`
  | "toolchain-unsound" {
  if (failures.length === 0) return `verify-failed:${step}`;
  // #1879 — the compiler was proven unable to judge, so the step is not the
  // thing that failed. Checked first: no per-step cap may swallow the one
  // finding that says every green this cycle reported is void.
  if (failures.some(isToolchainUnsoundFailure)) return "toolchain-unsound";
  const noVerdict = (f: string) =>
    isHostExhaustionFailure(f) ||
    isVerifyTimeoutFailure(f) ||
    isVerifyOutputOverflowFailure(f) ||
    isBuildResidueFailure(f) ||
    isVerifyEnvFaultFailure(f);
  if (!failures.every(noVerdict))
    return baselineRedOnly ? `verify-baseline-red:${step}` : `verify-failed:${step}`;
  // #2679 — every collected module failed to import and no test row ran: the
  // command ran and judged nothing. It leads the other no-verdict arms inside
  // the guard because it is the one entry that says the COMMAND executed — a
  // host that could not fork never started it, and a killed run reached its
  // bound — so the diagnosis an operator can act on is the environment the
  // command resolved, not the pid ceiling or the time bound. It sits after the
  // toolchain canary (a compiler proven unsound outranks everything) and after
  // the every-noVerdict guard, so one real failure beside it still reads
  // `verify-failed` — the same placement rule the residue branch documents.
  if (failures.some(isVerifyEnvFaultFailure)) return `verify-env:${step}`;
  if (failures.some(isHostExhaustionFailure)) return `verify-env:${step}`;
  // #2799 — a run that printed past its output bound judged nothing either: its
  // middle was never kept, so no assertion in it was read. It sits with the
  // other environment refusals rather than beside the timeout arm below — the
  // actionable diagnosis is the output bound, not the clock, and an operator
  // sent to `PI_ENSEMBLE_VERIFY_SUITE_TIMEOUT_MS` would raise a number that
  // changes nothing. Same placement rule as the two arms above it: inside the
  // every-no-verdict guard, so one real failure beside it still reads
  // `verify-failed`.
  if (failures.some(isVerifyOutputOverflowFailure)) return `verify-env:${step}`;
  // #1324 — a run killed at its bound decided this cap BEFORE anything else
  // can: "the bound was too short" is the actionable diagnosis, and it stays
  // actionable whether or not the gate also declined on residue. Checking the
  // residue flag first is what made `[timeout] + [residue]` read as
  // `verify-env` (and, pre-fold, as `verify-failed`) instead of the timeout
  // the operator can actually fix. The check is `some`, not `every`, for the
  // same reason: one kill among no-verdict entries is the thing to report.
  if (failures.some(isVerifyTimeoutFailure)) return `verify-timeout:${step}`;
  // #1421 — nothing was killed and the gate declined to run at all: an
  // environment refusal, not a verdict on the code.
  if (buildResidueOnly) return `verify-env:${step}`;
  return `verify-failed:${step}`;
}

/**
 * PR338 — format an exec error with a bounded, attribution-aware output
 * tail. #723 — anchors on the last sub-command's `FAILED: <file>` marker
 * (see work-driver-exec-error.ts) so a combined multi-stage verify-cmd run
 * never reports an earlier PASSING sub-command's output as the failure.
 */
export function formatExecError(
  // #2799 — `overflow` and `timedOutKill` are the two fields that tell a
  // chatty run from a hung one; `killed` alone cannot, because both set it.
  e: Error & {
    stdout?: string;
    stderr?: string;
    killed?: boolean;
    timedOutKill?: boolean;
    overflow?: string;
    /** The command the executor ran — the overflow sentence names it. */
    cmd?: string;
  },
  timeoutMsg: string,
  failMsg: string,
  // #2799 — the bound the overflow sentence names, so the number is the one
  // the run actually ran under and not a second constant that can drift.
  maxBufferBytes = VERIFY_GATE_MAX_BUFFER,
) {
  const { tail, attributed } = extractAttributedTail(`${e.stdout ?? ""}\n${e.stderr ?? ""}`, 1500);
  // The trace is skipped when the window already carries the note of its own
  // (another caller built it): a project gate that echoes the harness's wording
  // must not make the trace lie, and one run must not trace twice. The check
  // reads the note this module exports, so it is a check on the harness's own
  // composition and not on gate output: an untrusted stream cannot silence a
  // driver diagnostic it never wrote (see the constant's note on full matching).
  if (!attributed && tail && !tail.includes(UNATTRIBUTED_NOTE))
    trace(
      "work-driver: exec error tail is unattributed (the shared failure-line table named no line)",
    );
  const suffix = tail ? (attributed ? tail : `${tail} ${UNATTRIBUTED_NOTE}`) : undefined;
  // #2799 — the output bound is asked BEFORE the kill, because an overflow IS a
  // kill: `killed: true` with `timedOutKill: false` and the stream named. A
  // caller that got here on either shape is told which one it got; the
  // `killed`-alone test below would (and did) hand an overflow the timeout
  // sentence and the time knob, accusing a chatty gate of a stall.
  if (e.overflow !== undefined) {
    const msg = verifyOutputOverflowFailure(
      e.cmd ?? "",
      overflowWhere(failMsg),
      e.overflow,
      maxBufferBytes,
    );
    return suffix ? `${msg}\n${suffix}` : msg;
  }
  if (isTimedOutKill(e)) return timeoutMsg;
  const detail = suffix ?? e.message?.slice(0, 300) ?? "";
  // A command the host could not fork never ran: say so, rather than
  // reporting "failed" in the same words a real defect gets. Read from the
  // reported evidence, not the whole stream — a passing stage that merely
  // prints the phrase must not relabel a real failure further down.
  if (isHostForkExhaustion(detail)) {
    return hostExhaustionFailure(
      failMsg.replace(" failed in ", " in "),
      detail,
      pidLimitSnapshot(),
    );
  }
  return `${failMsg}: ${detail}`;
}

/**
 * #2799 — the location part of an overflow sentence, lifted out of the caller's
 * own failure message. The caller composed that string, so it is the only place
 * the cwd the run happened in exists; the formatter invents nothing it was not
 * handed. Whatever the caller wrote after the command is the location.
 */
function overflowWhere(failMsg: string): string {
  const afterCmd = failMsg.replace(/^[^`]*`[^`]*`/, "").trim();
  return afterCmd.length > 0 ? afterCmd : "in the worktree";
}

/** #285 — normalise a scope path like git would spell it. */
export function normaliseScopePath(raw: string) {
  return raw.trim().replace(/^\.\//, "").replace(/\/+$/, "");
}

/** PR338 — validate a git SHA before shell interpolation. A type guard, so a
 *  caller that has checked one does not re-cast it to satisfy the diff reader. */
const VALID_SHA_RE = /^[0-9a-f]{40}$/;
export function isValidSha(s: string | undefined): s is string {
  return typeof s === "string" && VALID_SHA_RE.test(s);
}

/**
 * The exact arm group 5 mutates, exported so the mutant is anchored on a
 * literal the test reads back rather than a hand-typed copy that can drift from
 * the source and silently mutate nothing.
 */
export const TOOLCHAIN_UNSOUND_CAP_ARM =
  '  if (failures.some(isToolchainUnsoundFailure)) return "toolchain-unsound";\n';

/** #307 — maximum number of net-removed test blocks tolerated in a diff. */
export function testDeleteTolerance() {
  const env = Number(process.env.PI_ENSEMBLE_TEST_DELETE_TOLERANCE);
  if (!Number.isFinite(env) || env < 0) return 0;
  return Math.floor(env);
}

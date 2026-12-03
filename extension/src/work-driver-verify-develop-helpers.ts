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
import { redactThenBound } from "./text-flatten.ts";
import { trace } from "./trace.ts";
import { isBuildResidueFailure } from "./work-driver-dirty-root-classify.ts";
import {
  extractAttributedTail,
  hostExhaustionFailure,
  isHostExhaustionFailure,
  isHostForkExhaustion,
  pidLimitSnapshot,
} from "./work-driver-exec-error.ts";
import { isToolchainUnsoundFailure } from "./work-driver-toolchain-canary.ts";
import { verifyTimeoutMs } from "./work-driver-verify-budget.ts";
import { isVerifyEnvFaultFailure } from "./work-driver-verify-env-fault.ts";
import {
  type KilledGateRun,
  isTimedOutKill,
  isVerifyTimeoutFailure,
  verifyTimeoutFailure,
} from "./work-driver-verify-timeout-failure.ts";
import { VERIFY_TIMEOUT_LABEL } from "./work-driver-verify-timeout-label.ts";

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

// The wall-clock timeout family — its label, its sentence composer, and the readers a
// gate seam calls — lives in `work-driver-verify-timeout-failure.ts` and
// `-label.ts` (file-size cap, AGENTS.md §12). Re-exported here because every existing
// seam, and the test that pins each sentence, imports this module by name.
export {
  VERIFY_TIMEOUT_LABEL,
  boundText,
  isTimedOutKill,
  isVerifyTimeoutFailure,
  type KilledGateRun,
  verifyHangFailure,
  verifyTimeoutFailure,
} from "./work-driver-verify-timeout-failure.ts";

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

/**
 * #2799 — leads a failure string for a verify run the executor STOPPED at its output
 * bound. Its own label, and not the timeout one, because the two describe different
 * things and the operator's fix is different: raising a time knob for a run that
 * printed too much changes nothing, and reading a chatty suite as a hung one sends the
 * operator looking for a stall that never happened.
 *
 * A ROUTING label only, and it belongs to the no-verdict shapes alone. A run the
 * executor drained to its own exit reached a VERDICT — its exit code — and is reported
 * as the ordinary red or green that verdict is, with the elision stated in its own
 * words (see {@link verifyOutputElidedNotice}). Nothing derived from a drained run carries
 * this label, so nothing derived from one can be routed to a no-verdict cap.
 *
 * The label also never sits inside the project's own stream — the in-stream elision
 * notice is `[output elided]` (`exec-tree.ts`) — precisely so bytes the project wrote
 * cannot carry the marker the cap router keys on.
 */
export const VERIFY_OUTPUT_OVERFLOW_LABEL = "[verify-output-overflow]";

/**
 * #2799 — the clause every no-verdict overflow sentence
 * {@link verifyOutputOverflowFailure} produces carries, and the second thing
 * {@link isVerifyOutputOverflowFailure} matches. A constant rather than a phrase lifted
 * out of the reason template: the sentence around it is composed from the command, the
 * stream and the location, and a substring of those is a thing a later edit could reword
 * out from under the router.
 */
export const VERIFY_OUTPUT_OVERFLOW_SENTENCE = "the run reached no verdict about the code";

/**
 * #2799 — the exact arm `verifyCapFor` takes for an output-bound kill, exported as a
 * literal the mutant anchors on (the `TOOLCHAIN_UNSOUND_CAP_ARM` precedent): a
 * hand-typed copy in a test can drift from the source and mutate nothing.
 */
export const VERIFY_OUTPUT_OVERFLOW_CAP_ARM =
  "  if (failures.some(isVerifyOutputOverflowFailure)) return `verify-env:${step}`;\n";

/**
 * #2799 — how much of a caller-composed part of an overflow sentence is published.
 * The import-fault arm's bound (`ENV_FAULT_REASON_MAX`), so the sentences in this
 * family are published under the same ceiling.
 */
const VERIFY_OUTPUT_OVERFLOW_PUBLISHED_MAX = 400;

/**
 * #2799 — the sentence for a run the executor KILLED at its output bound (the
 * non-drain shape, and the only shape {@link isVerifyOutputOverflowFailure} answers
 * to). Names the stream and the bound, because those are the two facts the operator
 * can act on — make the gate quieter, or bound the run elsewhere — and says plainly
 * that what is shown is a head and a tail: the middle was never seen, so the run
 * reached no verdict about the code. That last clause is
 * {@link VERIFY_OUTPUT_OVERFLOW_SENTENCE}, and it is what routes this failure to a
 * no-verdict cap rather than `verify-failed`.
 *
 * The bound is stated in characters, because the pump counts JavaScript string length
 * — UTF-16 code units of the decoded stream — not bytes on the pipe.
 */
export function verifyOutputOverflowFailure(
  cmd: string,
  where: string,
  stream: string,
  maxBufferChars: number,
): string {
  // The command is the project's own command string, which routinely carries a token
  // or a userinfo password, and this sentence is published to the handoff and the PR.
  // Same reader the fork-exhaustion and import-fault arms use for the parts they
  // publish: redact first, then bound, so the clip cannot cut a token into a form the
  // screen no longer recognises.
  const publishedCmd = redactThenBound(cmd, VERIFY_OUTPUT_OVERFLOW_PUBLISHED_MAX).text;
  const publishedWhere = redactThenBound(where, VERIFY_OUTPUT_OVERFLOW_PUBLISHED_MAX).text;
  return `${VERIFY_OUTPUT_OVERFLOW_LABEL} verify command \`${publishedCmd}\` wrote more than the ${countText(maxBufferChars)} output bound allows on ${stream} ${publishedWhere} — the output was truncated to its head and tail, so ${VERIFY_OUTPUT_OVERFLOW_SENTENCE}; raising a time bound will not help, the run was never stopped by the clock`;
}

/**
 * #2799 — the ONE line a drained run's failure text carries about its elision: the
 * count the pump recorded, in the units the pump counted, with the project's command
 * named through the same redaction the kill sentence uses.
 *
 * This is deliberately NOT {@link verifyOutputOverflowFailure}. A drained run was read
 * to its own exit and answered with its own exit code, so it reached a VERDICT; the
 * only thing the bound decided was how much of it is quoted. Uttering the no-verdict
 * clause over it would route a judged red to `verify-env` and cost the cycle the
 * corrective round the gate exists to spend.
 */
export function verifyOutputElidedNotice(cmd: string, omitted: number): string {
  const publishedCmd = redactThenBound(cmd, VERIFY_OUTPUT_OVERFLOW_PUBLISHED_MAX).text;
  return `${VERIFY_OUTPUT_ELIDED_LABEL} \`${publishedCmd}\`: ${omitted} character(s) of the gate's output were omitted between the head and the tail — the run was read to its end and judged on its own exit code`;
}

/**
 * The tag of {@link verifyOutputElidedNotice}, exported so the test that pins the
 * wording reads the one the formatter emits. Distinct from the routing label by
 * design: a drained run's text must be distinguishable from a no-verdict overflow by
 * the cap router, which reads only the routing label.
 */
export const VERIFY_OUTPUT_ELIDED_LABEL = "[output-elided]";

/**
 * A count as a person reads it: whole MiB, else KiB, else the plain count with its
 * unit named. Shares its shape with the time bound below because both are "the number
 * this run ran under" and an operator reads them in the same sentence.
 */
function countText(count: number): string {
  if (count >= 1024 * 1024 && count % (1024 * 1024) === 0) return `${count / 1024 / 1024} MiB`;
  if (count >= 1024 && count % 1024 === 0) return `${count / 1024} KiB`;
  return `${count} characters`;
}

/**
 * #2799 — the character ceiling the develop verify gate and the product-smoke gate
 * run under, and the number their overflow sentence names. One home, so the bound a
 * run got and the sentence reporting it crossed cannot disagree; it is the
 * executor's own head-plus-tail retention, which is what a drained run can hold and
 * still name its bound truthfully. Characters, as everywhere in this family: the
 * pump counts string length, not bytes on the pipe.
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

/**
 * #2799 — a failure string the driver reported as past its output bound.
 *
 * The label ALONE is not enough, for the reason `isVerifyEnvFaultFailure` documents:
 * this predicate decides whether a develop gate parks `verify-env:develop` (no
 * corrective round) or `verify-failed:develop` (one round, blamed on the diff), so
 * project output that merely prints the bracketed tag must not answer it. The two
 * clauses are the label this file emits and the sentence its formatter writes — a
 * failure the driver made carries both, and one that only quotes the label carries
 * neither. The label is also never written into the project's stream (the in-stream
 * notice is `[output elided]`), so this stays a predicate on the harness's own
 * composition and never on gate output.
 */
export function isVerifyOutputOverflowFailure(failure: string): boolean {
  return (
    failure.includes(VERIFY_OUTPUT_OVERFLOW_LABEL) &&
    failure.includes(VERIFY_OUTPUT_OVERFLOW_SENTENCE)
  );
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
  // `outputTruncated` is the drained shape: the run was not killed, it printed more
  // than the executor quotes, and its own exit decided the verdict.
  e: Error & {
    stdout?: string;
    stderr?: string;
    killed?: boolean;
    timedOutKill?: boolean;
    overflow?: string;
    outputTruncated?: { stream: "stdout" | "stderr"; omitted: number };
    /** The command the executor ran — the overflow sentence names it. */
    cmd?: string;
  },
  timeoutMsg: string,
  failMsg: string,
  // #2799 — the bound the overflow sentence names, REQUIRED: a default here would
  // let the sentence quote a number the run never ran under. Every caller threads the
  // bound it actually passed to the executor (the gates pass `VERIFY_GATE_MAX_BUFFER`).
  maxBufferChars: number,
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
      maxBufferChars,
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
  // #2799 — the drained shape lands here: an ordinary red, whose verdict the child's
  // own exit decided. All the elision changes is that the omitted count is stated, in
  // its own line, BEFORE the 1500-character tail window — so a consumer that keeps
  // only the tail of this string still reads it. It is never handed the no-verdict
  // overflow sentence above, and so never caps `verify-env`.
  const body = `${failMsg}: ${detail}`;
  if (e.outputTruncated !== undefined) {
    return `${verifyOutputElidedNotice(e.cmd ?? "", e.outputTruncated.omitted)}\n${body}`;
  }
  return body;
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

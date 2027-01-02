/**
 * adversarial-verdict-reask — when a reviewer's reply carries no readable
 * verdict, ask it for the verdict line alone, in a second child on the SAME
 * session.
 *
 * The shape this exists for: a reviewer writes its whole report — the findings
 * and the `VERDICT:` line — inside one closed ``` fence. The candidate reader
 * (`adversarial-verdict-read.ts`) refuses fenced lines BY DESIGN: a verdict
 * inside a code block is a verdict being shown, not signed, and a whole-reply
 * reader cannot tell a fenced signature from a quoted example. So the round
 * reads `verdictParsed: false` and the loop hands back an infrastructure failure
 * over a review that was actually performed.
 *
 * The loop cannot steer the child it already has: `spawnSpecialist` closes the
 * reviewer's stdin at its first `agent_end` and reaps it. So the re-ask is a
 * short follow-up child on the reviewer's own session file — the plumbing lives
 * in `adversarial-verdict-reask-child.ts`, and the vocabulary both sides share
 * lives in `adversarial-verdict-reask-constants.ts`. The model sees its own
 * previous reply, so the ask is one sentence and the answer is one line.
 *
 * What makes this safe rather than a second bite at the verdict:
 *
 *   - the answer goes through the SAME strict reader (`parseVerdict`), so a
 *     fenced answer, a menu echo or an absent answer is still unreadable and
 *     still lands on the loop's infrastructure failure;
 *   - the ask names no verdict VALUE, so the reply cannot be a menu run;
 *   - the round keeps the ORIGINAL reviewer's transcript, model and death cause:
 *     the re-ask's own result is never accumulated into the loop's tally, folded
 *     into the round, or allowed to re-point `lastTranscript` / `lastModel`;
 *   - on a spawn failure, a timeout or a missing session the round falls back to
 *     exactly the infrastructure failure this replaced. Nothing is ever passed on
 *     an absent answer.
 */

import { classifyDispatchOutcome } from "./adversarial-classify.ts";
import { infraFailureResult } from "./adversarial-retry.ts";
import { spawnVerdictReaskChild } from "./adversarial-verdict-reask-child.ts";
import type {
  ReaskFailure,
  ReaskOutcome,
  ReaskRoundFailure,
  VerdictReaskFn,
} from "./adversarial-verdict-reask-child.ts";
import {
  VERDICT_REASK_LABEL,
  VERDICT_REASK_NOTE,
  VERDICT_REASK_PROMPT,
  VERDICT_REASK_SOURCE_TAG,
} from "./adversarial-verdict-reask-constants.ts";
import { gateIntegrityFields } from "./gate-integrity.ts";
import { emitSteered } from "./lifecycle-events.ts";
import { type OneShotFailureFields, oneShotFailureDetail } from "./rpc-oneshot-child.ts";
import { trace } from "./trace.ts";
import type { AdversarialVerdict, DispatchResult } from "./types.ts";

/** Re-exported so the loop's params module names the seam type without reaching
 * across the child seam for it. */
export type { ReaskOutcome, VerdictReaskFn } from "./adversarial-verdict-reask-child.ts";
import type { RoundRecord } from "./adversarial-usage.ts";
import { parseVerdict, toRoundRecords } from "./adversarial-verdict.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import { tighterBound } from "./spawn-child-bound.ts";

/**
 * The ONE reader of the re-ask switch. `PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK`
 * is default ON; only the literal `"0"` restores the pre-fix shape, in which an
 * unreadable verdict goes straight to the loop's infrastructure failure. Read at
 * CALL time, as every sibling switch is, so an operator can flip it between
 * rounds of a live cycle.
 */
export function adversarialVerdictReaskEnabled(): boolean {
  return process.env.PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK !== "0";
}

/** The lifecycle channels a recovered verdict travels on. A `trace()` line alone
 * is invisible in scrollback, so the ask is ALSO surfaced as a steered event on
 * the job — one event per ask, carrying the tag as its source so a reader can
 * tell a recovered verdict from the review's own reply by value. */
function emitVerdictReask(jobId: string | undefined, role: string): void {
  // One event per ask, on the channel the operator actually sees — a `trace()`
  // line is invisible in scrollback. The job id falls back to the tag so an ask
  // outside a job's scope still surfaces rather than being filed under an id no
  // reader can trace.
  emitSteered(
    jobId ?? VERDICT_REASK_SOURCE_TAG,
    VERDICT_REASK_LABEL,
    role,
    VERDICT_REASK_PROMPT,
    VERDICT_REASK_SOURCE_TAG,
  );
}

/** The answer a re-ask yielded that the strict reader still refused — the
 * fenced answer, the menu echo, the prose. The round falls back to the same
 * infrastructure failure an absent answer gets; the reply travels only so the
 * loop can say WHY nothing was readable. */
export interface ReaskUnreadable {
  unreadable: true;
  text: string;
  gateIntegrityEvents?: DispatchResult["gateIntegrityEvents"];
}

/** What the loop keeps from a successful re-ask: the STATUS the answer states,
 * the re-ask child's own reply and cost, and the tag naming where the verdict
 * came from. The round's findings and raw text stay the reviewer's own reply —
 * a re-ask signs a verdict, it does not write findings. */
export interface ReaskedVerdict {
  /** The status the re-ask's answer states, read by the SAME strict reader. */
  status: AdversarialVerdict["status"];
  /** The re-ask child's own final reply — kept for the trace, not the round. */
  text: string;
  ms: number;
  usage: DispatchResult["usage"];
  source: typeof VERDICT_REASK_SOURCE_TAG;
  gateIntegrityEvents?: DispatchResult["gateIntegrityEvents"];
}

/**
 * Ask the reviewer's own session for just the verdict line.
 *
 * Returns `undefined` when no child was asked (the dispatch named no session
 * file), and `{failure}` for every way an ask can fail — a spawn that died, a
 * timeout, a missing session, an empty answer. The round's answer to all of them
 * is the same infrastructure failure; the kind is kept only for the record
 * (#2745), never to pass a round on.
 */
async function reaskAdversarialVerdict(args: {
  transcriptPath: string | undefined;
  role: string;
  model?: string;
  cwd?: string;
  /** The job the ask is surfaced under, so the scrollback line lands beside the
   * round it belongs to rather than under a synthetic id. */
  jobId?: string;
  /** Injected in tests; production is {@link spawnVerdictReaskChild}. */
  reask?: VerdictReaskFn;
  /** #2755: what the run's deadline leaves a child sent now; the ask takes the smaller. */
  deadlineKillMs?: () => number | undefined;
}): Promise<
  | ReaskedVerdict
  | ReaskUnreadable
  | { failure: ReaskFailure; loopEvidence?: DispatchResult["loopEvidence"] }
  | undefined
> {
  const transcriptPath = args.transcriptPath;
  if (transcriptPath === undefined || transcriptPath === "") return undefined;
  const reask = args.reask ?? spawnVerdictReaskChild;
  // Read both ceilings when the child is called. A deadline that has already
  // expired buys no zero-bound child; a live one tightens the role's ceiling.
  const deadlineLeft = args.deadlineKillMs?.();
  if (deadlineLeft !== undefined && deadlineLeft <= 0) return { failure: "timeout" };
  const boundMs = tighterBound(adversarialChildBoundMs(), deadlineLeft);
  const start = Date.now();
  // The seam is an injected function, and a promise that REJECTS is a failure like
  // any other: this is the one call site, and an exception here would propagate
  // through `reaskRoundOnce` into the round body and end the loop. Every way the
  // ask can fail — an `{ok:false}` outcome, or a rejection — is folded into the
  // same `undefined` that means "no re-ask ran", which is the infrastructure
  // failure the round already produced.
  const out = await reask({
    transcriptPath,
    role: args.role,
    ...(args.model === undefined ? {} : { model: args.model }),
    ...(args.cwd === undefined ? {} : { cwd: args.cwd }),
    boundMs,
    prompt: VERDICT_REASK_PROMPT,
  })
    .then((value) => {
      // The seam's fulfilment value is not the child's to validate: the type says
      // `ReaskOutcome`, and a stub (or any future seam) that resolves `undefined`, a
      // string, or an `ok: true` with no `text` would throw on the read below and
      // take the round down. An answer this reader cannot read IS a no-answer, which
      // is the arm the caller already handles — so the shape is checked here, once,
      // rather than trusted.
      const shape = value as { ok?: unknown; text?: unknown; reason?: unknown } | null;
      if (shape === null || typeof shape !== "object" || typeof shape.ok !== "boolean") {
        trace(`adversarial: verdict re-ask seam answered with a non-outcome for ${transcriptPath}`);
        // A child that never ran has no diagnosis to give, and this row says so by
        // carrying NEITHER field: `undefined`, not `""`, because an empty tail would
        // state that the child printed an empty line.
        return { ok: false, reason: "no-answer", stderrTail: undefined, exit: undefined } as const;
      }
      if (shape.ok === true && typeof shape.text !== "string") {
        trace(`adversarial: verdict re-ask seam answered ok with no text for ${transcriptPath}`);
        return { ok: false, reason: "no-answer", stderrTail: undefined, exit: undefined } as const;
      }
      return value as ReaskOutcome;
    })
    .catch((err: unknown) => {
      const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      trace(`adversarial: verdict re-ask threw (${reason}) for ${transcriptPath}`);
      return { ok: false, reason: "spawn-failed" } as const;
    });
  if (!out.ok) {
    // The round falls through to the infrastructure failure it had before this
    // call existed, so this line is the only place a failed ask leaves a trace —
    // the child's own diagnosis (its exit and redacted stderr tail) is printed
    // HERE, at the consumer that decides what the round does next, because that
    // is the line an operator greps when a round lost its verdict.
    //
    // The detail fields are read through the shared shape rather than off `out`
    // directly: the two synthetic rows above (a seam that fulfilled something this
    // reader cannot read) name a reason but never reached a child, and a row with
    // nothing to say contributes the empty string, which is what a silent failure
    // has always printed.
    const diagnosis: OneShotFailureFields = out as OneShotFailureFields;
    trace(
      `adversarial: verdict re-ask got no answer (${out.reason}${oneShotFailureDetail(diagnosis)}) for ${transcriptPath ?? "<none>"}`,
    );
    return {
      failure: out.reason,
      ...gateIntegrityFields(out),
      ...("loopEvidence" in out && out.loopEvidence !== undefined
        ? { loopEvidence: out.loopEvidence }
        : {}),
    };
  }
  // The answer is read by the SAME strict reader the reviewer's reply goes
  // through, so a fenced answer, a menu echo or prose stays unreadable here
  // exactly as it was in the reviewer's own reply. The reply is handed back
  // rather than dropped: the round keeps the ORIGINAL reviewer's text as its
  // findings, and the reason the ask failed is the thing an operator reads.
  const answer = parseVerdict(out.text);
  if (answer.verdictParsed !== true) {
    trace(`adversarial: verdict re-ask answered without a readable verdict for ${transcriptPath}`);
    return { unreadable: true, text: out.text, ...gateIntegrityFields(out) };
  }
  trace(`${VERDICT_REASK_SOURCE_TAG}: verdict obtained from a second child on ${transcriptPath}`);
  emitVerdictReask(args.jobId, args.role);
  return {
    status: answer.status,
    text: out.text,
    ms: Date.now() - start,
    usage: out.usage,
    source: VERDICT_REASK_SOURCE_TAG,
    ...gateIntegrityFields(out),
  };
}

/** The loop's one call into this module: re-ask an unreadable round once, and
 * fold only the re-ask's COST into the tally.
 *
 * Returns the re-asked verdict, or `undefined` — and `undefined` means the round
 * keeps the outcome it had before this call existed. The reviewer's own result is
 * never re-attributed: the round's transcript, model and kill cause stay the
 * original dispatch's, which is what `classifyReviewer` and the budget projection
 * downstream read.
 */
export async function reaskRoundVerdict(
  adv: DispatchResult,
  round: number,
  tally: { accumulateUsageOnly: (r: DispatchResult) => void },
  reask?: VerdictReaskFn,
  jobId?: string,
  /** The tree the round's review was dispatched in — the loop's `workCwd`. The
   * production child runs there, so it follows up the review it belongs to
   * rather than the parent's cwd. */
  cwd?: string,
): Promise<ReaskedRoundVerdict | undefined> {
  return (await reaskRoundAttempt(adv, round, tally, reask, jobId, cwd))?.recovered;
}

/** {@link reaskRoundVerdict}, keeping what the record needs: `undefined` when no
 * child was asked, else the recovered verdict or the kind of failure (#2745). */
async function reaskRoundAttempt(
  adv: DispatchResult,
  round: number,
  tally: { accumulateUsageOnly: (r: DispatchResult) => void },
  reask?: VerdictReaskFn,
  jobId?: string,
  cwd?: string,
  deadlineKillMs?: () => number | undefined,
): Promise<ReaskAttempt | undefined> {
  const recovered = await reaskAdversarialVerdict({
    transcriptPath: adv.transcriptPath,
    role: adv.role,
    ...(adv.model === undefined ? {} : { model: adv.model }),
    ...(cwd === undefined || cwd === "" ? {} : { cwd }),
    ...(jobId === undefined ? {} : { jobId }),
    ...(reask === undefined ? {} : { reask }),
    ...(deadlineKillMs === undefined ? {} : { deadlineKillMs }),
  });
  if (recovered === undefined) return undefined;
  if ("failure" in recovered)
    return {
      recovered: undefined,
      failure: recovered.failure,
      ...gateIntegrityFields(recovered),
      ...(recovered.loopEvidence === undefined ? {} : { loopEvidence: recovered.loopEvidence }),
    };
  if ("unreadable" in recovered) {
    // Nothing was salvaged, so nothing was spent beyond the ask itself — but the
    // child still ran, and an operator reading the totals should see it.
    trace(
      `adversarial: round ${String(round)} re-ask answered without a readable verdict — ` +
        `head ${JSON.stringify(recovered.text.slice(0, 120))}`,
    );
    return { recovered: undefined, failure: "unreadable", ...gateIntegrityFields(recovered) };
  }
  // The cost of the child is the round's; its attribution is nobody's.
  tally.accumulateUsageOnly({
    role: adv.role,
    ok: true,
    text: "",
    toolUses: [],
    ms: recovered.ms,
    exitCode: 0,
    usage: recovered.usage,
    ...gateIntegrityFields(recovered),
  });
  trace(`adversarial: round ${String(round)} ${VERDICT_REASK_NOTE} (${recovered.source})`);
  // The round's verdict object: the STATUS from the re-ask, the findings and raw
  // text of the reviewer's own reply. A fix prompt or a PR body built from this
  // sees the review that was performed, not the one-line follow-up.
  return {
    recovered: {
      verdict: {
        status: recovered.status,
        findings: adv.text,
        raw: adv.text,
        verdictParsed: true,
      },
      source: recovered.source,
    },
  };
}

/** What {@link reaskRoundVerdict} hands the loop: the round's verdict object,
 * re-pointed at the re-asked status with the reviewer's own text, and the tag
 * naming where it came from. */
export interface ReaskedRoundVerdict {
  verdict: AdversarialVerdict;
  source: typeof VERDICT_REASK_SOURCE_TAG;
}

/**
 * The loop's gate on a re-ask, in one call.
 *
 * The two conditions live here rather than in the round body so the loop reads
 * as one statement and the switch's off arm is a function the loop never enters:
 * an aborted loop asks nothing, and with
 * `PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK=0` no child is reached at all. `cwd` is
 * threaded from the loop's `workCwd` — the same value `runPhase` was handed — so
 * the second child of a round starts in the tree the round reviewed and never in
 * the parent's process directory.
 */
export async function reaskRoundOnce(
  adv: DispatchResult,
  round: number,
  tally: { accumulateUsageOnly: (r: DispatchResult) => void },
  params: {
    verdictReask?: VerdictReaskFn;
    workCwd?: string;
    deadlineKillMs?: () => number | undefined;
  },
  jobId?: string,
  signal?: { aborted: boolean },
): Promise<ReaskAttempt | undefined> {
  if (!adversarialVerdictReaskEnabled() || signal?.aborted === true) return undefined;
  return reaskRoundAttempt(
    adv,
    round,
    tally,
    params.verdictReask,
    jobId,
    params.workCwd,
    params.deadlineKillMs,
  );
}

/** #2745 — what {@link reaskRoundOnce} hands the loop when a child was ASKED: the
 * recovered verdict, or `undefined` and the kind of failure. `undefined` in place
 * of the whole attempt means no child was asked — the switch is off, the loop was
 * aborted, or the dispatch named no session file. */
export interface ReaskAttempt {
  recovered: ReaskedRoundVerdict | undefined;
  failure?: ReaskRoundFailure;
  loopEvidence?: DispatchResult["loopEvidence"];
  gateIntegrityEvents?: DispatchResult["gateIntegrityEvents"];
}

/** Record one round and turn a refusal in its re-ask into the cap result. */
export function recordAdversarialRound(
  adv: DispatchResult,
  asked: ReaskAttempt | undefined,
  round: number,
  rounds: RoundRecord[],
  verdict: AdversarialVerdict,
  infraCtx: Parameters<typeof infraFailureResult>[4],
): {
  recovered: ReaskedRoundVerdict | undefined;
  finalVerdict: AdversarialVerdict;
  cap?: DispatchResult;
} {
  const recovered = asked?.recovered;
  const finalVerdict = recovered?.verdict ?? verdict;
  rounds.push({ round, verdict: finalVerdict, ms: adv.ms, ...reaskRecordField(asked) });
  if (asked?.failure === "refusal-loop") {
    const refusalResult: DispatchResult = {
      ...adv,
      ...(asked === undefined ? {} : gateIntegrityFields(asked)),
      ok: false,
      killCause: "refusal-loop",
      ...(asked.loopEvidence === undefined ? {} : { loopEvidence: asked.loopEvidence }),
    };
    return {
      recovered,
      finalVerdict,
      cap: infraFailureResult(
        round,
        "review",
        refusalResult,
        classifyDispatchOutcome(refusalResult),
        reaskInfraCtx(infraCtx, asked, rounds),
      ),
    };
  }
  return { recovered, finalVerdict };
}

/** #2745 — the round record's re-ask fields: absent when no child was asked (the
 * pre-feature record, byte for byte), `verdictFromReask: true` when the ask
 * recovered the verdict, and `false` with `reaskFailure` naming why when it did
 * not — so a lost verdict says whether the rescue ran and what stopped it. */
function reaskRecordField(
  asked: ReaskAttempt | undefined,
): Pick<RoundRecord, "verdictFromReask" | "reaskFailure"> {
  if (asked === undefined) return {};
  if (asked.recovered !== undefined) return { verdictFromReask: true };
  return { verdictFromReask: false, ...(asked.failure ? { reaskFailure: asked.failure } : {}) };
}

/** #2745 — the infrastructure-failure context for a round the re-ask was attempted
 * on: the result carries the loop's own round records, so the failed attempt
 * (`verdictFromReask: false`) reaches the caller instead of the empty list. A round
 * no ask touched keeps the pre-feature empty list. */
export function reaskInfraCtx<C extends { toRoundRecords: (rounds: never[]) => unknown }>(
  ctx: C,
  asked: ReaskAttempt | undefined,
  rounds: RoundRecord[],
): C & { gateIntegrityEvents?: DispatchResult["gateIntegrityEvents"] } {
  return asked === undefined
    ? ctx
    : { ...ctx, toRoundRecords: () => toRoundRecords(rounds), ...gateIntegrityFields(asked) };
}

/** The result text of a round whose verdict arrived through the re-ask: the
 * round's own prose, preceded by the clause that names where the verdict came
 * from. With no re-ask the text is the caller's, unchanged, byte for byte. */
export function reaskResultText(
  recovered: { source: typeof VERDICT_REASK_SOURCE_TAG } | undefined,
  text: string,
): string {
  if (recovered === undefined) return text;
  return `${VERDICT_REASK_NOTE} (${recovered.source}).\n\n${text}`;
}

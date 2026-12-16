/**
 * lean-direct-proof-fix — on a direct-only run, the proof review's proven HIGH/CRITICAL regressions (a
 * check red at the head and green at the base, both run by the driver) are fixed in a loop bounded by
 * progress, never by minutes (#2751).
 *
 * The proof review (`lean-direct-proof-review.ts`) itself only discloses, and that is the shipped
 * default: with `PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX` not at `"1"` the review's findings are disclosed
 * and the head is never moved. With it at `"1"`, once the review completes:
 *
 *  1. The BLOCKING set is every HIGH or CRITICAL finding whose check is red on an assertion in every
 *     run at the head and GREEN at the base. A finding red at the base too, or unproven, is disclosed
 *     and never blocks. An empty set runs nothing, and the step's record is the disclose-only bytes.
 *     Such a check may assert old behaviour the issue asked to change, and undoing the change would
 *     turn it green: the dispute of 5 answers the first, the witness of 3 the second.
 *  2. Every reviewer check that is GREEN at the head before round 1 (unproven findings included) is a
 *     GUARD, re-run each round with the proven checks. A check is its file AND its command: two
 *     findings on one file with different commands are run and judged apart.
 *  3. A WITNESS is a check of the behaviour the issue asks for, red on an assertion at the base and
 *     green in every run at the head (`lean-direct-proof-witness.ts`, which states its limits). An
 *     independent child writes them before round 1; a guard that meets the definition counts. With none
 *     the head is not moved: no round runs and the blocking findings lead the summary as UNFIXED.
 *     A finding the witnesses do not COVER (`lean-direct-proof-sufficiency.ts`) has none: it stays out
 *     of the loop, leads the summary as UNFIXED, and a round that turns its check green is rejected.
 *  4. A ROUND is one fixer child in the run's worktree at the newest accepted head, with the
 *     reviewer's check files laid in it (never the witness child's), briefed with the issue, the
 *     blocking checks and why the round before did not count (`lean-direct-proof-fix-prompt.ts`),
 *     bracketed by the same ref snapshot the reviewer is: a moved ref ends the step as `review
 *     incomplete`. Its tree is folded by the direct step's source-only rule with every check path
 *     protected, so check and test files never ship.
 *  5. The brief has the fixer weigh the issue first. A `DISPUTE: <check> | <issue sentence>` line
 *     quoting one complete sentence of the issue takes that finding, by file and command, out of the
 *     blocking set; it is listed as disputed, never counted as fixed, and a round, this one or a later
 *     one, that turns a disputed check green undid what was disputed and is rejected.
 *  6. The round is ACCEPTED only on progress: every witness is still green in every re-run, at least
 *     one blocking check is, every check green at the last accepted head still is, no disputed check
 *     is, and the direct gate re-run at the new head passes `gateProblem`
 *     (`lean-direct-proof-fix-gate.ts`). Only then is the head pushed, unforced, through the
 *     network-git wrapper. Otherwise the worktree goes back to the last accepted head and the reason
 *     goes to the next fixer.
 *  7. A dispute that takes a finding out is progress too. The loop ends when the set is empty or on the
 *     second round in a row without progress, so it is bounded by the number of findings. The step's
 *     own clock and budget plumbing still stop it: the clock is read before each child and by every
 *     check run, and each child is armed from the review step's row. A fixer that could not be started
 *     is no round: it ends the loop with that reason.
 *
 * The step stays `done` and the run still ends at `handback` as a draft, which reads origin's head:
 * the newest accepted one. The reason opens with the loop's counts, the gate's before/after, origin's
 * delivered sha and the REMAINING findings, then the disputed ones, the witnesses and each rejection.
 */
import { neutraliseEvidence } from "./comment-evidence.ts";
import { type GateRead, gateAt, gateProblem } from "./lean-direct-proof-fix-gate.ts";
import { type Dispute, proofFixPrompt, readDisputes } from "./lean-direct-proof-fix-prompt.ts";
import {
  type RoundCtx,
  foldRound,
  keyOf,
  originHead,
  passClock,
  pushBranch,
  statesAt,
} from "./lean-direct-proof-fix-round.ts";
import {
  type CheckState,
  PROOF_MAX_FINDINGS,
  PROOF_SEVERITIES,
  type ProofFinding,
  type ProofVerdict,
} from "./lean-direct-proof-review-checks.ts";
import {
  layChecks,
  refsMoved,
  refsSnapshot,
  runFixerDependentRefKeys,
} from "./lean-direct-proof-review-tree.ts";
import { findWitnesses } from "./lean-direct-proof-witness.ts";
import { directWriteFence } from "./lean-direct-step.ts";
import { provisionWorktree } from "./lean-project-provision.ts";
import { isNoPassReason } from "./lean-roster-no-pass.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import {
  type BudgetArms,
  type DispatchUsageRow,
  budgetSentence,
  dispatchUsageRow,
} from "./lean/step-budget.ts";

/**
 * Whether a direct-only run's proven HIGH/CRITICAL findings are fixed. Off unless the variable is
 * the literal `1`: the review is disclose-only with the variable absent, and `0`, `""`, `true` or any
 * other spelling leave it off — a loop that moves the head is bought deliberately, not by default.
 */
export function leanDirectProofFixEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX === "1";
}

type Judged = { finding: ProofFinding; verdict: ProofVerdict };

const BLOCKING_SEVERITIES: readonly string[] = ["CRITICAL", "HIGH"];

/** How many rounds in a row may make no progress before the loop ends. */
const MAX_IDLE = 2;

/** A proven check: red on an assertion at the head every run, and asked at the base. */
const isProven = (j: Judged): boolean => j.verdict.proven && j.verdict.regression !== undefined;

/** Whether a finding is one that can block at all. */
export const isBlockingSeverity = (f: ProofFinding): boolean =>
  BLOCKING_SEVERITIES.includes(f.severity);

/** The findings that block: HIGH or above, red at the head and green at the base. */
export function blockingOf(judged: readonly Judged[]): ProofFinding[] {
  return judged
    .filter(
      (j) => j.verdict.proven && j.verdict.regression === true && isBlockingSeverity(j.finding),
    )
    .map((j) => j.finding);
}

export interface ProofFixInput extends RoundCtx {
  issueBody: string;
  /** The head the proof review judged; origin's head when the loop starts. */
  head: string;
  judged: readonly Judged[];
  /** Arms one fixer from the review step's row, exactly as the reviewer was armed. */
  arm: () => BudgetArms;
  rows: DispatchUsageRow[];
  /** The direct gate's reading of `head`, from the direct step's record. */
  gate: GateRead | undefined;
}

/** What the loop's summary line counts, as values: the shadow certificate reads these. */
export interface ProofFixFacts {
  /** The newest accepted head, or the one the loop started from. */
  head: string;
  /** The gate's reading of `head`, when a round moved it. */
  gate?: GateRead;
  remaining: number;
  /** Of `remaining`, those no witness of the requested behaviour covers. */
  unfixed: number;
  disputed: number;
  witnesses: number;
  /** Origin's head as the loop ended, or `"unread"`. */
  origin: string;
}

/** The loop's summary line, its facts, and — when a ref moved under the fixer — why the step is incomplete. */
export interface ProofFixResult {
  summary: string;
  facts: ProofFixFacts;
  incomplete?: string;
}

/**
 * Run the loop. A round's own failure is a rejection with its reason disclosed; only a moved ref is
 * returned as `incomplete`, which the review turns into `review incomplete`.
 */
export async function proofFixLoop(i: ProofFixInput): Promise<ProofFixResult> {
  const { ctx, deps, branch } = i;
  const { repoRoot, issue } = ctx;
  const wt = specifyWorktreePath(repoRoot, issue);
  // The refs this loop holds still: the dependent set of the run's recorded base, minus the keys
  // the round's own commit and the fold move (`lean-direct-proof-review-tree.ts`).
  const fixerWatched = runFixerDependentRefKeys(branch, ctx.run);
  const initial = blockingOf(i.judged);
  let blocking = initial;
  let current = i.head;
  let gate = i.gate;
  let rejectedGate: string | undefined;
  const green = new Map<string, ProofFinding>();
  const disputes: (Dispute & { findings: ProofFinding[] })[] = [];
  const notes: string[] = [];
  let rounds = 0;
  let accepted = 0;
  let incomplete: string | undefined;
  const row = (f: ProofFinding) => neutraliseEvidence(`${f.severity} ${f.claim} (${f.check})`);

  /** The worktree at `current`, clean and provisioned, with the checks laid when asked. */
  const putBack = async (lay: boolean): Promise<string | undefined> => {
    try {
      await resetWorktreeToBase(deps.exec, wt, current, branch);
      await provisionWorktree(deps.exec, repoRoot, wt);
      if (lay && !(await layChecks(deps, repoRoot, wt, current, i.checks)))
        return "the checks could not be laid in the run's worktree";
      return undefined;
    } catch (err) {
      return `the run's worktree could not be put at ${current.slice(0, 12)}: ${(err as Error).message}`;
    }
  };

  // The guards: the unproven checks (at most `PROOF_MAX_FINDINGS`, CRITICAL first) that run green at
  // the head before any fixer touches it. A reading the clock cut runs no round at all.
  const provenKeys = new Set(i.judged.filter(isProven).map((j) => keyOf(j.finding)));
  const runnable = i.judged
    .filter((j) => !isProven(j) && i.checks.has(j.finding.check))
    .map((j) => j.finding)
    // A check the review proved red is not its own guard when a second statement of it ran green.
    .filter((f) => f.command.includes(f.check) && !provenKeys.has(keyOf(f)))
    .sort((a, b) => PROOF_SEVERITIES.indexOf(a.severity) - PROOF_SEVERITIES.indexOf(b.severity))
    .slice(0, PROOF_MAX_FINDINGS);
  const before = runnable.length === 0 ? new Map() : await statesAt(i, current, runnable, 0);
  if (typeof before === "string")
    notes.push(`the loop did not run: the guards could not be read: ${before}`);
  else
    for (const f of runnable) if (before.get(keyOf(f))?.state === "green") green.set(keyOf(f), f);
  const guards = runnable.filter((f) => green.has(keyOf(f)));
  const witnesses =
    typeof before === "string" ? undefined : await findWitnesses({ ...i, blocking }, guards);
  incomplete = witnesses?.incomplete;
  const found = witnesses?.found ?? [];
  // What the witnesses do not cover is not worked on, and no round may turn it green on the way.
  const uncovered = found.length === 0 ? [] : (witnesses?.uncovered ?? []);
  const isUncovered = (f: ProofFinding): boolean =>
    uncovered.some((u) => keyOf(u.finding) === keyOf(f));
  blocking = blocking.filter((f) => !isUncovered(f));
  for (const f of found) green.set(keyOf(f), f);
  // The witness checks are laid in the scratch tree and protected in the fold, never put before a fixer.
  const judging = { ...i, checks: new Map([...i.checks, ...(witnesses?.checks ?? [])]) };
  const tracked = [...found, ...guards, ...i.judged.filter(isProven).map((j) => j.finding)];

  // A gate that was red, or `unknown` because no roster test passed, is read once more here: the direct
  // step's record keeps no test ids, and a round over such a gate is judged by them. A reading that is
  // not the same verdict again leaves the record's strict rule.
  if (
    found.length > 0 &&
    blocking.length > 0 &&
    incomplete === undefined &&
    (gate?.verdict === "red" || (gate?.verdict === "unknown" && isNoPassReason(gate.reason))) &&
    !i.stopped()
  ) {
    // The record is re-read from git: the direct gate's own fix round can fold bytes and re-gate after the
    // review step loaded its record, and the strict rule below only means anything of the record held now.
    const read = (await putBack(false)) === undefined ? await gateAt(i) : undefined;
    if (read?.verdict === gate.verdict && read.cut !== true && read.ids !== undefined)
      gate = { ...gate, ...(gate.verdict === "red" ? {} : { reason: read.reason }), ids: read.ids };
  }

  /** Why a fixer could not be started: no round, and the loop's end. */
  let unstarted: string | undefined;
  /** The readings of the last accepted head, once there is one. */
  let last: ReadonlyMap<string, CheckState> | undefined;
  /** The witnesses that rejected the newest round, when they did. */
  let blockedBy = "";

  /**
   * One fixer and its judgement: why the round was rejected, or `undefined` when its head was accepted or
   * when a dispute was all it brought. A moved ref sets `incomplete`, a dispatch that threw `unstarted`.
   */
  const playRound = async (previous: string | undefined): Promise<string | undefined> => {
    const refsBefore = await refsSnapshot(deps, repoRoot, issue);
    // Armed as the fixer is sent: the snapshot took its own time.
    const budget = i.arm();
    const { childBoundMs: budgetBoundMs, ...arms } = budget.opts;
    let result: Awaited<ReturnType<ReviewDeps["dispatch"]>>;
    try {
      result = await deps.dispatch(
        {
          role: "developer",
          cwd: wt,
          prompt: proofFixPrompt({
            issue,
            issueBody: i.issueBody,
            worktree: wt,
            baseSha: ctx.run.baseSha,
            blocking,
            ...(previous === undefined ? {} : { previous }),
            ...(last === undefined
              ? {}
              : {
                  since: {
                    head: i.head,
                    reading: (f: ProofFinding) => last?.get(keyOf(f))?.why ?? "not run",
                  },
                }),
          }),
        },
        {
          childBoundMs: budgetBoundMs,
          writeFence: directWriteFence(wt, repoRoot, issue),
          ...arms,
          extraArgs: ["--no-skills"],
        },
      );
    } catch (err) {
      unstarted = (err as Error)?.message ?? String(err);
      return undefined;
    }
    rounds++;
    blockedBy = "";
    i.rows.push(dispatchUsageRow(result));
    // The same dependent-ref rule the reviewer's bracket applies, read from the run's recorded base,
    // minus the keys a fixer's commit legitimately moves: the run's own branch and the worktree HEAD
    // are the fold's to judge (it squashes a child's commits and refuses a HEAD that left the
    // round's head); the base ref, origin's head of the branch and the stash are not a round's to
    // move — a moved stash is the fixer running `git stash`, which the brief forbids.
    const refsAfter = await refsSnapshot(deps, repoRoot, issue);
    incomplete = refsMoved(refsBefore, refsAfter, branch, fixerWatched);
    if (incomplete !== undefined) {
      if (refsBefore.get(STASH) !== refsAfter.get(STASH))
        incomplete = `the fixer ran git stash: ${incomplete}`;
      return incomplete;
    }
    // The loop's own accepted push is not a foreign move of origin's head: the next round's
    // before-snapshot is taken after it, so a move counted here is one nobody in this loop made.
    // Pinned behaviourally by (G2b) in `test-lean-direct-proof-fix-guards.ts`.
    const fired = budget.fired(result);
    if (fired !== undefined) return budgetSentence("review", fired);
    if (!result.ok || result.killCause !== undefined || result.errorStop !== undefined)
      return `the fixer failed (${result.killCause ?? result.errorStop ?? `exit ${String(result.exitCode)}`})`;
    const read = readDisputes(result.text ?? "", blocking, i.issueBody);
    for (const d of read.honoured)
      disputes.push({ ...d, findings: blocking.filter((f) => keyOf(f) === keyOf(d)) });
    blocking = blocking.filter((f) => !read.honoured.some((d) => keyOf(d) === keyOf(f)));
    const also = read.refused.map((w) => `; ${w}`).join("");

    const newHead = await foldRound(judging, wt, current, rounds);
    if (typeof newHead !== "string") {
      if (newHead.why !== "") return `${newHead.why}${also}`;
      return read.honoured.length > 0 ? undefined : `no source change${also}`;
    }
    const states = await statesAt(judging, newHead, tracked, rounds);
    if (typeof states === "string") return states;
    const isGreen = (f: ProofFinding): boolean => states.get(keyOf(f))?.state === "green";
    const undone = found.filter((f) => !isGreen(f));
    if (undone.length > 0) {
      blockedBy = undone.map((f) => `${f.check} (${f.claim})`).join(", ");
      return `a witness of the requested behaviour turned red: ${blockedBy}${also}`;
    }
    if (!blocking.some(isGreen)) return `no blocking check turned green${also}`;
    const against = disputes.filter((d) => d.findings.some(isGreen)).map((d) => d.check);
    if (against.length > 0) return `a disputed check turned green: ${against.join(", ")}`;
    const undoneToo = uncovered.filter((u) => isGreen(u.finding)).map((u) => u.finding.check);
    if (undoneToo.length > 0)
      return `a check no witness covers turned green: ${undoneToo.join(", ")}${also}`;
    const broken = [...green.values()].filter((f) => !isGreen(f)).map((f) => f.check);
    if (broken.length > 0) return `a green check turned red: ${broken.join(", ")}${also}`;
    // The engine reads the deadline only between steps: a gate is not started past the step's stop.
    const gateStop = i.stopped();
    if (gateStop !== undefined) return `stopped before its gate: ${gateStop}`;
    const after = await gateAt(i);
    const rejected = gateProblem(gate, after);
    const unpushed = rejected === undefined ? await pushBranch(i, wt) : undefined;
    // Saved as the push lands, so a step that dies later still says the head is not the direct one. A
    // push can be reported failed and have landed: the round is rejected, and origin is at its head.
    if (
      rejected === undefined &&
      (unpushed === undefined || (await originHead(i, wt)) === newHead)
    ) {
      const gateRead = after.verifiedHead === newHead ? { gate: after.verdict } : {};
      ctx.noteProgress?.({ directMoved: { head: newHead, ...gateRead } });
    }
    const why = rejected ?? unpushed;
    if (why !== undefined) {
      rejectedGate = after.verdict;
      return why;
    }
    current = newHead;
    accepted++;
    gate = after;
    last = states;
    for (const f of tracked) if (isGreen(f)) green.set(keyOf(f), f);
    blocking = blocking.filter((f) => !green.has(keyOf(f)));
    return undefined;
  };

  // A round makes progress when its head was accepted or a dispute took a finding out of the set. One
  // round without progress hands its reason to the next fixer; the second in a row ends the loop.
  let idle = 0;
  let previous: string | undefined;
  while (blocking.length > 0 && found.length > 0 && incomplete === undefined && idle < MAX_IDLE) {
    // Asked before a fixer is bought: the step's stop, and whether a check pass could start at all. A
    // round whose checks cannot run cannot be accepted, so it buys nobody.
    const stop = i.stopped() ?? passClock(i).stop();
    if (stop !== undefined) {
      notes.push(`stopped before round ${String(rounds + 1)}: ${stop}`);
      break;
    }
    const unready = await putBack(true);
    if (unready !== undefined) {
      notes.push(`round ${String(rounds + 1)} not run: ${unready}`);
      break;
    }
    const left = blocking.length;
    previous = await playRound(previous);
    if (unstarted !== undefined) {
      notes.push(`the loop ended: the fixer was not started: ${unstarted}`);
      break;
    }
    if (previous !== undefined) {
      const unput = await putBack(false);
      notes.push(
        `round ${String(rounds)} rejected: ${previous}${unput === undefined ? "" : `; ${unput}`}`,
      );
    }
    idle = blocking.length < left ? 0 : idle + 1;
  }
  if (idle === MAX_IDLE)
    notes.push(
      `the loop ended: two rounds in a row made no progress${blockedBy === "" ? "" : `; the last was blocked by the witness ${blockedBy}`}`,
    );
  // A dispute-only last round, or a fixer that never started, leaves the check files in the tree.
  if ((rounds > 0 && previous === undefined) || unstarted !== undefined) await putBack(false);

  // A disputed check is never in `green`: the round that would turn it green is rejected.
  const fixed = initial.filter((f) => green.has(keyOf(f))).length;
  const left = [...uncovered.map((u) => u.finding), ...blocking];
  const remaining = left.length === 0 ? "none" : left.map(row).join(" / ");
  const disputedText =
    disputes.length === 0
      ? ""
      : `; DISPUTED: ${disputes.map((d) => `${d.findings.map(row).join(" + ")} | ${neutraliseEvidence(d.sentence)}`).join(" / ")}`;
  const witnessText =
    found.length === 0
      ? ""
      : `; WITNESS (same model, may be narrow): ${found.map((f) => neutraliseEvidence(`${f.claim} (${f.check})`)).join(" / ")}`;
  const noteText = notes.length === 0 ? "" : `; ${notes.map(neutraliseEvidence).join("; ")}`;
  const unfixed =
    uncovered.length > 0
      ? `UNFIXED, no witness of the requested behaviour covers it: ${uncovered.map((u) => `${row(u.finding)} (why: ${neutraliseEvidence(u.why)})`).join(" / ")}; `
      : witnesses === undefined || found.length > 0 || incomplete !== undefined
        ? ""
        : `UNFIXED, no witness of the requested behaviour so the head was not moved: ${remaining} (why: ${neutraliseEvidence(witnesses.why)}); `;
  // The gate of the DELIVERED head; a rejected round's reading is reported beside it.
  const gateText = `${i.gate?.verdict ?? "absent"}→${gate?.verdict ?? "absent"}${rejectedGate === undefined ? "" : ` rejectedGate=${rejectedGate}`}`;
  const delivered = await originHead(i, wt);
  const summary = `proof fix: ${unfixed}rounds=${String(rounds)} accepted=${String(accepted)} fixed=${String(fixed)} disputed=${String(disputes.length)} remaining=${String(left.length)} gate=${gateText} delivered=${delivered}; REMAINING: ${remaining}${disputedText}${witnessText}${noteText}`;
  const facts: ProofFixFacts = {
    head: current,
    ...(current === i.head || gate === undefined ? {} : { gate }),
    remaining: left.length,
    unfixed: found.length === 0 ? left.length : uncovered.length,
    disputed: disputes.reduce((n, d) => n + d.findings.length, 0),
    witnesses: found.length,
    origin: delivered,
  };
  return incomplete === undefined ? { summary, facts } : { summary, facts, incomplete };
}

/** Where `git stash` writes, in every worktree of the repo. */
const STASH = "local refs/stash";

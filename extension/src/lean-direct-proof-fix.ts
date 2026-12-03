/**
 * lean-direct-proof-fix — on a direct-only run, the proof review's proven HIGH/CRITICAL regressions (a
 * check red at the head and green at the base, both run by the driver) are fixed in a loop bounded by
 * progress, never by minutes (#2751).
 *
 * The proof review (`lean-direct-proof-review.ts`) is disclose-only. With
 * `PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX` on (the shipped default), once it completes:
 *
 *  1. The BLOCKING set is every HIGH or CRITICAL finding whose check is red on an assertion in every
 *     run at the head and GREEN at the base. A finding red at the base too, or unproven, is disclosed
 *     and never blocks. An empty set runs nothing, and the step's record is the disclose-only bytes.
 *     Such a check may assert old behaviour the issue asked to change, and undoing the change would
 *     turn it green: 4 answers the first, the revert rule of 5 the second.
 *  2. Every reviewer check that is GREEN at the head before round 1 (unproven findings included) is a
 *     GUARD, re-run each round with the proven checks.
 *  3. A ROUND is one fixer child in the run's worktree at the newest accepted head, with the check
 *     files laid in it, briefed with the issue and the blocking checks
 *     (`lean-direct-proof-fix-prompt.ts`), bracketed by the same ref snapshot the reviewer is: a
 *     moved ref ends the step as `review incomplete`. Its tree is folded by the direct step's
 *     source-only rule with every check path protected, so check and test files never ship.
 *  4. The brief has the fixer weigh the issue first. A `DISPUTE: <check> | <issue sentence>` line
 *     quoting the issue takes that finding out of the blocking set; it is disclosed, and a round that
 *     turns a disputed check green undid what was disputed and is rejected.
 *  5. The round is ACCEPTED only on progress (`lean-direct-proof-fix-round.ts`): every file the
 *     delivered head changed still differs from the base (`revertProblem`, which states what it
 *     cannot see), at least one blocking check is green in every re-run, every check green at the
 *     last accepted head is still green, no disputed check is green, and the direct gate
 *     re-run at the new head passes `gateProblem`. Only then is the head pushed, unforced, through
 *     the network-git wrapper. Otherwise the worktree goes back to the last accepted head and the
 *     loop ends.
 *  6. Each round shrinks the set or ends the loop, so it is bounded by the number of findings. The
 *     step's own clock and budget plumbing still stop it: the clock is read before each round and by
 *     every check run, and each fixer is armed from the review step's row.
 *
 * The step stays `done` and the run still ends at `handback` as a draft, which reads origin's head:
 * the newest accepted one. The reason opens with the loop's counts, the gate's before/after, origin's
 * delivered sha and the REMAINING findings.
 */
import { neutraliseEvidence } from "./comment-evidence.ts";
import { proofFixPrompt, readDisputes } from "./lean-direct-proof-fix-prompt.ts";
import {
  type GateRead,
  type RoundCtx,
  foldRound,
  gateAt,
  gateProblem,
  originHead,
  passClock,
  pushBranch,
  revertProblem,
  statesAt,
} from "./lean-direct-proof-fix-round.ts";
import {
  PROOF_MAX_FINDINGS,
  PROOF_SEVERITIES,
  type ProofFinding,
  type ProofVerdict,
} from "./lean-direct-proof-review-checks.ts";
import { layChecks, refsMoved, refsSnapshot } from "./lean-direct-proof-review-tree.ts";
import { directWriteFence } from "./lean-direct-step.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import {
  type BudgetArms,
  type DispatchUsageRow,
  budgetSentence,
  dispatchUsageRow,
} from "./lean/step-budget.ts";
import { provisionWorktree } from "./worktree-provision.ts";

/** Whether a direct-only run's proven HIGH/CRITICAL findings are fixed. Only `"0"` turns it off. */
export function leanDirectProofFixEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX !== "0";
}

type Judged = { finding: ProofFinding; verdict: ProofVerdict };

const BLOCKING_SEVERITIES: readonly string[] = ["CRITICAL", "HIGH"];

/** A proven check: red on an assertion at the head every run, and asked at the base. */
const isProven = (j: Judged): boolean => j.verdict.proven && j.verdict.regression !== undefined;

/** The findings that block: HIGH or above, red at the head and green at the base. */
export function blockingOf(judged: readonly Judged[]): ProofFinding[] {
  return judged
    .filter(
      (j) =>
        j.verdict.proven &&
        j.verdict.regression === true &&
        BLOCKING_SEVERITIES.includes(j.finding.severity),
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

/** The loop's summary line, and — when a ref moved under the fixer — why the step is incomplete. */
export interface ProofFixResult {
  summary: string;
  incomplete?: string;
}

/**
 * Run the loop. A round's own failure ends the loop with its reason disclosed; only a moved ref is
 * returned as `incomplete`, which the review turns into `review incomplete`.
 */
export async function proofFixLoop(i: ProofFixInput): Promise<ProofFixResult> {
  const { ctx, deps, branch } = i;
  const { repoRoot, issue } = ctx;
  const wt = specifyWorktreePath(repoRoot, issue);
  const initial = blockingOf(i.judged);
  let blocking = initial;
  let current = i.head;
  let gate = i.gate;
  let rejectedGate: string | undefined;
  const green = new Set<string>();
  const disputes: { check: string; sentence: string }[] = [];
  const notes: string[] = [];
  let rounds = 0;
  let accepted = 0;
  let incomplete: string | undefined;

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
  const reject = async (why: string): Promise<void> => {
    const left = await putBack(false);
    notes.push(`round ${String(rounds)} rejected: ${why}${left === undefined ? "" : `; ${left}`}`);
  };

  // The guards: the unproven checks (at most `PROOF_MAX_FINDINGS`, CRITICAL first) that run green at
  // the head before any fixer touches it. A reading the clock cut runs no round at all.
  const runnable = i.judged
    .filter((j) => !isProven(j) && i.checks.has(j.finding.check))
    .map((j) => j.finding)
    .filter((f) => f.command.includes(f.check))
    .sort((a, b) => PROOF_SEVERITIES.indexOf(a.severity) - PROOF_SEVERITIES.indexOf(b.severity))
    .slice(0, PROOF_MAX_FINDINGS);
  const before = runnable.length === 0 ? new Map() : await statesAt(i, current, runnable, 0);
  if (typeof before === "string")
    notes.push(`the loop did not run: the guards could not be read: ${before}`);
  else for (const [check, s] of before) if (s.state === "green") green.add(check);
  const guards = runnable.filter((f) => green.has(f.check));
  const tracked = [...i.judged.filter(isProven).map((j) => j.finding), ...guards];

  while (blocking.length > 0 && typeof before !== "string") {
    // Asked before a fixer is bought: the step's stop, and whether a check pass could start at all. A
    // round whose checks cannot run cannot be accepted, so it buys nobody.
    const stop = i.stopped() ?? passClock(i).stop();
    if (stop !== undefined) {
      notes.push(`stopped before round ${String(rounds + 1)}: ${stop}`);
      break;
    }
    rounds++;
    const unready = await putBack(true);
    if (unready !== undefined) {
      notes.push(`round ${String(rounds)} not run: ${unready}`);
      break;
    }
    const budget = i.arm();
    const { childBoundMs: budgetBoundMs, ...arms } = budget.opts;
    const refsBefore = await refsSnapshot(deps, repoRoot, issue);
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
      await reject(`the fixer could not be started: ${(err as Error)?.message ?? String(err)}`);
      break;
    }
    i.rows.push(dispatchUsageRow(result));
    // The same bracket the reviewer gets: a ref the fixer moved is the step's incomplete, not a round.
    // The run's own branch and worktree HEAD are the fold's to judge (it squashes a child's commits
    // and refuses a HEAD that left the round's head); any other ref, or origin, is not a round's.
    incomplete = refsMoved(
      othersOf(refsBefore, branch),
      othersOf(await refsSnapshot(deps, repoRoot, issue), branch),
      branch,
    );
    if (incomplete !== undefined) {
      await reject(incomplete);
      break;
    }
    const fired = budget.fired(result);
    if (fired !== undefined) {
      await reject(budgetSentence("review", fired));
      break;
    }
    if (!result.ok || result.killCause !== undefined || result.errorStop !== undefined) {
      await reject(
        `the fixer failed (${result.killCause ?? result.errorStop ?? `exit ${String(result.exitCode)}`})`,
      );
      break;
    }
    const disputed = readDisputes(result.text ?? "", blocking, i.issueBody);
    disputes.push(...disputed);
    blocking = blocking.filter((f) => !disputed.some((d) => d.check === f.check));

    const newHead = await foldRound(i, wt, current, rounds);
    if (typeof newHead !== "string") {
      if (blocking.length > 0 || newHead.why !== "")
        await reject(newHead.why || "no source change");
      else await putBack(false);
      break;
    }
    const reverted = await revertProblem(i, wt, i.head, newHead);
    if (reverted !== undefined) {
      await reject(reverted);
      break;
    }
    const states = await statesAt(i, newHead, tracked, rounds);
    if (typeof states === "string") {
      await reject(states);
      break;
    }
    if (!blocking.some((f) => states.get(f.check)?.state === "green")) {
      await reject("no blocking check turned green");
      break;
    }
    const undone = disputes.filter((d) => states.get(d.check)?.state === "green");
    if (undone.length > 0) {
      await reject(`a disputed check turned green: ${undone.map((d) => d.check).join(", ")}`);
      break;
    }
    const broken = [...green].filter((c) => states.get(c)?.state !== "green");
    if (broken.length > 0) {
      await reject(`a green check turned red: ${broken.join(", ")}`);
      break;
    }
    // The engine reads the deadline only between steps: a gate is not started past the step's stop.
    const gateStop = i.stopped();
    if (gateStop !== undefined) {
      await reject(`stopped before its gate: ${gateStop}`);
      break;
    }
    const after = await gateAt(i);
    const gateWhy = gateProblem(gate, after);
    if (gateWhy !== undefined) {
      rejectedGate = after.verdict;
      await reject(gateWhy);
      break;
    }
    const unpushed = await pushBranch(i, wt);
    if (unpushed !== undefined) {
      rejectedGate = after.verdict;
      await reject(unpushed);
      break;
    }
    current = newHead;
    accepted++;
    gate = after;
    for (const [check, s] of states) if (s.state === "green") green.add(check);
    blocking = blocking.filter((f) => !green.has(f.check));
  }

  const fixed = initial.filter((f) => green.has(f.check)).length;
  const row = (f: ProofFinding) => neutraliseEvidence(`${f.severity} ${f.claim} (${f.check})`);
  const remaining = blocking.length === 0 ? "none" : blocking.map(row).join(" / ");
  const disputedText =
    disputes.length === 0
      ? ""
      : `; DISPUTED: ${disputes.map((d) => neutraliseEvidence(`${d.check} | ${d.sentence}`)).join(" / ")}`;
  const noteText = notes.length === 0 ? "" : `; ${notes.map(neutraliseEvidence).join("; ")}`;
  // The gate of the DELIVERED head; a rejected round's reading is reported beside it.
  const gateText = `${i.gate?.verdict ?? "absent"}→${gate?.verdict ?? "absent"}${rejectedGate === undefined ? "" : ` rejectedGate=${rejectedGate}`}`;
  const delivered = await originHead(i, wt);
  const summary = `proof fix: rounds=${String(rounds)} accepted=${String(accepted)} fixed=${String(fixed)} disputed=${String(disputes.length)} remaining=${String(blocking.length)} gate=${gateText} delivered=${delivered}; REMAINING: ${remaining}${disputedText}${noteText}`;
  return incomplete === undefined ? { summary } : { summary, incomplete };
}

/** A ref snapshot without the run's own local branch and worktree HEAD. */
function othersOf(snap: ReadonlyMap<string, string>, branch: string): Map<string, string> {
  const own = new Set([`local refs/heads/${branch}`, "worktree HEAD"]);
  return new Map([...snap].filter(([k]) => !own.has(k)));
}

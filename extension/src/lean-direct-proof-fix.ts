/**
 * lean-direct-proof-fix — on a direct-only run, the proof review's PROVEN HIGH/CRITICAL findings are
 * fixed in a loop bounded by progress, never by minutes (#2751).
 *
 * The proof review (`lean-direct-proof-review.ts`) is disclose-only. With
 * `PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX` on (the shipped default), once it completes:
 *
 *  1. The BLOCKING set is every HIGH or CRITICAL finding whose check is proven at the head: red on an
 *     assertion in every run there, and asked at the base (a regression, or red there too). An empty
 *     set runs nothing, and the step's record is the disclose-only bytes.
 *  2. A ROUND is one fixer child (`FIXER_ROLE`) in the run's worktree at the newest accepted head,
 *     with the check files laid in it, briefed with the issue and the blocking checks
 *     (`lean-direct-proof-fix-prompt.ts`). Its tree is folded by the direct step's source-only rule
 *     (`normaliseDirectBuild`), with every check path added to the protected set: check files and
 *     test files are reverted, so neither ever ships.
 *  3. A `DISPUTE: <check> | <issue sentence>` line quoting the issue takes that finding out of the
 *     blocking set; it is disclosed.
 *  4. The round is ACCEPTED only on progress: re-run every proven check at the folded head
 *     (`checkState`, three runs, the driver's own copy of each check); at least one blocking check
 *     must now be green, no check green at the last accepted head may be anything but green, and the
 *     direct gate (`directVerifyOutcome`) re-run at the new head must not grade it worse than the last
 *     accepted head (green > unknown > red). Only then is the head pushed, unforced. Otherwise the
 *     worktree is put back on the last accepted head and the loop ends.
 *  5. The loop runs until the blocking set is empty or a round is rejected. Each round shrinks the
 *     set or ends the loop, so it is bounded by the number of findings. The step's own clock and
 *     budget plumbing still stop it: the clock is read before each round and by every check run,
 *     and each fixer is armed from the review step's row.
 *
 * The step stays `done` and the run still ends at `handback` as a draft, which reads origin's head:
 * the newest accepted one. The reason opens with the loop's counts and the REMAINING findings.
 */
import { neutraliseEvidence } from "./comment-evidence.ts";
import { normaliseDirectBuild } from "./lean-direct-fold.ts";
import { proofFixPrompt, readDisputes } from "./lean-direct-proof-fix-prompt.ts";
import {
  type CheckState,
  PROOF_CHECKS_TOTAL_MS,
  type ProofFinding,
  type ProofVerdict,
  checkState,
  proofClock,
} from "./lean-direct-proof-review-checks.ts";
import { layChecks } from "./lean-direct-proof-review-tree.ts";
import { directWriteFence } from "./lean-direct-step.ts";
import { type DirectVerify, directVerifyOutcome } from "./lean-direct-verify.ts";
import type { WorkConfig } from "./lean/config.ts";
import { protectedPathsOf } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { FIX_BOUND_MS } from "./lean/review.ts";
import { gitQuiet, resetWorktreeToBase } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import {
  type BudgetArms,
  type DispatchUsageRow,
  budgetSentence,
  dispatchUsageRow,
} from "./lean/step-budget.ts";
import { netRefProblem } from "./work-driver-net-git.ts";
import { provisionWorktree } from "./worktree-provision.ts";

/** Whether a direct-only run's proven HIGH/CRITICAL findings are fixed. Only `"0"` turns it off. */
export function leanDirectProofFixEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX !== "0";
}

type Judged = { finding: ProofFinding; verdict: ProofVerdict };
type Gate = DirectVerify["verdict"];

const BLOCKING_SEVERITIES: readonly string[] = ["CRITICAL", "HIGH"];
const GATE_RANK: Record<Gate, number> = { red: 0, unknown: 1, green: 2 };

/** A proven check: red on an assertion at the head every run, and asked at the base. */
const isProven = (j: Judged): boolean => j.verdict.proven && j.verdict.regression !== undefined;

/** The findings that block: proven, at HIGH or above. */
export function blockingOf(judged: readonly Judged[]): ProofFinding[] {
  return judged
    .filter((j) => isProven(j) && BLOCKING_SEVERITIES.includes(j.finding.severity))
    .map((j) => j.finding);
}

export interface ProofFixInput {
  ctx: HandlerCtx;
  deps: ReviewDeps;
  config: WorkConfig;
  issueBody: string;
  /** The run's derived branch. */
  branch: string;
  /** The head the proof review judged; origin's head when the loop starts. */
  head: string;
  /** The review's scratch tree, re-used to re-run the checks at each round's head. */
  scratch: string;
  checks: ReadonlyMap<string, Buffer>;
  judged: readonly Judged[];
  env: NodeJS.ProcessEnv;
  /** The review step's own stop (its budget or the cycle deadline's reserve). */
  stopped: () => string | undefined;
  /** Arms one fixer from the review step's row, exactly as the reviewer was armed. */
  arm: () => BudgetArms;
  rows: DispatchUsageRow[];
  /** The direct gate's verdict on `head`, from the direct step's record. */
  gate: Gate | undefined;
}

/**
 * Run the loop. Returns the summary the review's reason opens with; never throws for a round's own
 * failure (each one ends the loop with its reason disclosed).
 */
export async function proofFixLoop(i: ProofFixInput): Promise<string> {
  const { ctx, deps, branch } = i;
  const { repoRoot, issue } = ctx;
  const wt = specifyWorktreePath(repoRoot, issue);
  const tracked = i.judged.filter(isProven).map((j) => j.finding);
  const initial = blockingOf(i.judged);
  let blocking = initial;
  let current = i.head;
  let gate = i.gate;
  const green = new Set<string>();
  const disputes: { check: string; sentence: string }[] = [];
  const notes: string[] = [];
  let rounds = 0;
  let accepted = 0;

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

  while (blocking.length > 0) {
    const stop = i.stopped();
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
    let result: Awaited<ReturnType<ReviewDeps["dispatch"]>>;
    try {
      result = await deps.dispatch(
        {
          role: "developer",
          cwd: wt,
          prompt: proofFixPrompt({ issue, issueBody: i.issueBody, worktree: wt, blocking }),
        },
        {
          childBoundMs: Math.min(FIX_BOUND_MS, budgetBoundMs ?? Number.POSITIVE_INFINITY),
          writeFence: directWriteFence(wt, repoRoot, issue),
          ...arms,
        },
      );
    } catch (err) {
      await reject(`the fixer could not be started: ${(err as Error)?.message ?? String(err)}`);
      break;
    }
    i.rows.push(dispatchUsageRow(result));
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

    const newHead = await fold(i, wt, current, rounds);
    if (typeof newHead !== "string") {
      if (blocking.length > 0 || newHead.why !== "")
        await reject(newHead.why || "no source change");
      else await putBack(false);
      break;
    }
    const why = await judgeRound(i, newHead, tracked, blocking, green, gate);
    if (typeof why === "string") {
      await reject(why);
      break;
    }
    const unsafe = netRefProblem(`refs/heads/${branch}`);
    const pushed =
      unsafe === undefined
        ? await gitQuiet(deps.exec, wt, [
            "push",
            "origin",
            `refs/heads/${branch}:refs/heads/${branch}`,
          ])
        : undefined;
    if (pushed === undefined) {
      await reject(
        `could not push ${newHead.slice(0, 12)} to origin/${branch}${unsafe === undefined ? "" : ` (${unsafe})`}`,
      );
      break;
    }
    current = newHead;
    accepted++;
    gate = why.gate;
    for (const [check, s] of why.states) if (s.state === "green") green.add(check);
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
  return `proof fix: rounds=${String(rounds)} accepted=${String(accepted)} fixed=${String(fixed)} disputed=${String(disputes.length)} remaining=${String(blocking.length)} delivered=${current.slice(0, 12)}; REMAINING: ${remaining}${disputedText}${noteText}`;
}

/** Fold the round's tree, source only; the new head, or why there is none (`""`: no change). */
async function fold(
  i: ProofFixInput,
  wt: string,
  headBefore: string,
  round: number,
): Promise<string | { why: string }> {
  try {
    const report = await normaliseDirectBuild({
      exec: i.deps.exec,
      wt,
      repoRoot: i.ctx.repoRoot,
      branch: i.branch,
      headBefore,
      attempt: round,
      issue: i.ctx.issue,
      verify: i.config.verify,
      protected: [...(protectedPathsOf(i.config) ?? []), ...i.checks.keys()],
    });
    if (report.files.length === 0) return { why: "" };
  } catch (err) {
    return { why: `the fold refused the fixer's tree: ${(err as Error).message}` };
  }
  const head = (await gitQuiet(i.deps.exec, wt, ["rev-parse", "HEAD"]))?.stdout.trim() ?? "";
  return /^[0-9a-f]{40}$/.test(head) && head !== headBefore
    ? head
    : { why: "the fold left no new commit" };
}

/**
 * Judge a folded head: why it is rejected, or the check states and the gate verdict it is accepted
 * with.
 */
async function judgeRound(
  i: ProofFixInput,
  head: string,
  tracked: readonly ProofFinding[],
  blocking: readonly ProofFinding[],
  green: ReadonlySet<string>,
  gate: Gate | undefined,
): Promise<string | { states: Map<string, CheckState>; gate: Gate }> {
  if (!(await layChecks(i.deps, i.ctx.repoRoot, i.scratch, head, i.checks)))
    return `the scratch tree could not be put at ${head.slice(0, 12)}`;
  const clock = proofClock(PROOF_CHECKS_TOTAL_MS, i.stopped);
  const states = new Map<string, CheckState>();
  for (const f of tracked) {
    if (states.has(f.check)) continue;
    const s = await checkState(i.scratch, f, { env: i.env, clock });
    if (s.stopped !== undefined) return `stopped: ${s.stopped}`;
    states.set(f.check, s);
  }
  if (!blocking.some((f) => states.get(f.check)?.state === "green"))
    return "no blocking check turned green";
  const broken = [...green].filter((c) => states.get(c)?.state !== "green");
  if (broken.length > 0) return `a green check turned red: ${broken.join(", ")}`;
  const run = { branch: i.ctx.run.branch, baseSha: i.ctx.run.baseSha };
  const derived = i.ctx.run.derivedSpec;
  const after = await directVerifyOutcome(
    {
      repoRoot: i.ctx.repoRoot,
      issue: i.ctx.issue,
      run: derived === undefined ? run : { ...run, derivedSpec: derived },
    },
    { exec: i.deps.exec, loadConfig: i.deps.loadConfig, fetchIssueBody: i.deps.fetchIssueBody },
  ).catch((err: unknown): DirectVerify => ({ verdict: "unknown", reason: (err as Error).message }));
  if (gate !== undefined && GATE_RANK[after.verdict] < GATE_RANK[gate])
    return `the direct gate went ${gate} -> ${after.verdict}`;
  return { states, gate: after.verdict };
}

import path from "node:path";
import type { EarlyReviewRecord } from "./lean-direct-early-record.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { normaliseDirectBuild } from "./lean-direct-fold.ts";
import { directGateReserveMs } from "./lean-direct-gate-wall.ts";
import { LENGTH_REBUY_NOTE, leanDirectLengthRebuyEnabled } from "./lean-direct-length-rebuy.ts";
import { directPrompt } from "./lean-direct-prompt.ts";
import { directVerifyDeps, directVerifyOutcome } from "./lean-direct-verify.ts";
import type { DirectVerify } from "./lean-direct-verify.ts";
/**
 * lean-direct-step — the `direct` step: one plain build at the issue, before any oracle exists.
 *
 * The run reaches this step from `ready` when the mode is on. One dispatch is all it is: the seat
 * sees the problem statement and the criteria, has no frozen tests to satisfy and no
 * `report_blocked` valve (both belong to a seat formed around an oracle that does not exist yet —
 * see `lean-direct-prompt.ts`). Whatever the child leaves is folded into one commit under the
 * source-only rule (`lean-direct-fold.ts`), and the fold's own verify pass is asked as TELEMETRY
 * (`lean-direct-verify.ts`), because a head that was already red at the base must not be discarded
 * and must not bill a builder.
 *
 * The verdict is two answers and nothing else:
 *
 *   - **delivered** — the fold made a commit whose head differs from the one the step started at.
 *     The run goes review-ward with that head; `review` is the first verdict it is judged by.
 *   - **fell-through** — the fold kept nothing (an empty answer, a child that only wrote tests).
 *     The run goes to `specify`, which is what ran before this step existed.
 *
 * `fell-through` is never a fault, and a refusal never turns a delivered head back: a child that
 * died with work on the tree still delivers, because the fold keeps what it can and `review`
 * judges. A budget stop is handled HERE rather than routed — the seat is re-bought at most once,
 * under the same arms `build` uses, exactly as `build` re-buys its own ceiling-stopped child — and
 * the cap the run's build ceiling names is honoured before that second child goes out, so this step
 * can never spend a round the table has not billed. A verdict that carries no commit is a
 * fall-through, never an error: the spec path is the answer to "the direct attempt produced
 * nothing", and it is still there.
 */
import { changedSet } from "./lean/build-git.ts";
import type { BuildDispatch } from "./lean/build-types.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";
import type { ensureSpecifyWorktreeWithProvision } from "./lean/specify-tree.ts";
import {
  type BudgetArms,
  type BudgetFired,
  type DispatchUsageRow,
  dispatchUsageRow,
} from "./lean/step-budget.ts";
import { trace } from "./trace.ts";
import type { WriteFence } from "./write-fence-contract.ts";

/** What the run's base-commit config says about this project, as the step needs it. */
export interface DirectConfig {
  /** The project's `verify.test` runner template, quoted in the child's brief. */
  testRunner?: string;
  /** The project's configured protected globs. */
  protectedPaths?: readonly string[];
  /** The project's test location, for the source-only rule. */
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string };
  /** The run's `build` budget row, as the loader validated it (see `lean/config.ts`): the arms
   *  this step's child is bought with. */
  buildRow?: Partial<Record<"turns" | "tokens" | "minutes", number>>;
}

/** Why the attempt fell through, in the words the step log and the report carry. */
export const DIRECT_FELL_EMPTY = "the direct attempt kept no source change";
/** Appended when the fall-through followed an empty completion that was dispatched once more. */
export const DIRECT_EMPTY_RETRIED = "an empty completion was retried once";
export const DIRECT_FELL_NO_HEAD = "the direct attempt left no commit";
/** The run's build purse was already spent when the step was entered, so it bought nobody. */
export const DIRECT_FELL_PURSE = "the run's build purse was already spent";
/** The run's base-commit config could not be read, so the source-only rule had no test location. */
export const DIRECT_FELL_CONFIG = "the project config could not be read at the run's base";

/** The slice of the engine's handler context this step reads: the run, the repo and git. */
export interface DirectCtx {
  repoRoot: string;
  issue: number;
  exec: BuildExec;
  /** `run.branch` is the DERIVED branch — `specifyBranch(ctx.run.branch, issue)`, which the handler
   *  derives once (`lean-direct-handler.ts`) exactly as every sibling step derives it. The fold
   *  reads THIS, never the raw record field: `resetWorktreeToBase` reads an empty branch as "own no
   *  branch" and checks out detached, so a raw read would drop the attempt's commit on a HEAD no
   *  later step can name. */
  run: {
    branch: string;
    baseSha: string;
    /** The host deadline, or `undefined`; it clamps the head's gate (`lean-direct-gate-wall.ts`). */
    deadlineMs: number | undefined;
    /** The run is unprepared: its gate runs nothing (`lean-unprepared.ts`). */
    notConfigured?: boolean;
  };
  /** The run's clock, the deadline's reference. */
  now: () => number;
}

/** The step's outside calls; production wires them from the engine's own seams. */
export interface DirectStepDeps {
  dispatch: BuildDispatch;
  exec: BuildExec;
  /** Reads the run's base-commit config ONCE per visit: the runner to quote, the protected globs
   *  to hand the fold, and the project's test location for the source-only rule. */
  configure: () => Promise<DirectConfig>;
  /** Builds the arms one child is bought with, from the config row `configure` returned. */
  arm: (row: DirectConfig["buildRow"]) => BudgetArms;

  /** Rounds the table has already billed (`run.counters.buildAttempts`). */
  buildAttempts: number;
  /**
   * Put the run's worktree at the base and report the path, the links it has and any caveat: the same
   * primitive `specify`, `challenge` and the repair round use (`ensureSpecifyWorktreeWithProvision` in
   * production). A dependency because the tree is the step's own precondition — a FRESH run reaches
   * `direct` without having passed any step that creates the path — and a seam so a case can watch the
   * provisioning the real `directDeps` would do.
   */
  ensureTree: (
    o: Parameters<typeof ensureSpecifyWorktreeWithProvision>[1],
  ) => Promise<{ wt: string; linked: string[]; problem?: string }>;
  /** The cap a run may dispatch build-shaped rounds for. */
  maxBuildAttempts: number;
  /** The issue body, for the prompt's issue section. */
  issueBody?: string;
  /** The direct gate's deps; production is `directVerifyDeps()`. */
  verifyDeps?: ReturnType<typeof directVerifyDeps>;
  /** Buys the proof reviewer at the delivered head, beside the gate (`lean-direct-early-review.ts`). */
  startEarly?: (head: string, issueBody: string | undefined) => EarlyReviewRecord | undefined;
}

/** The direct seat's write fence: the same three paths the build seat gets. */
export function directWriteFence(wt: string, repoRoot: string, issue: number): WriteFence {
  return {
    root: wt,
    repo: repoRoot,
    // `<repoRoot>/tmp/lean-<issue>`: the worktree's parent is `.worktrees`, so one `..` from it is
    // the repo root — the scratch dir the scratch hygiene convention names.
    scratch: path.join(path.dirname(wt), "..", "tmp", `lean-${String(issue)}`),
  };
}

/** What the step decided; the machine reads `kind`. */
export interface DirectVerdict {
  kind: "delivered" | "fell-through";
  /** The commit the delivered head is. */
  head?: string;
  /** Why not, when the attempt fell through. */
  reason?: string;
  /** The direct gate's own reading of the head it delivered. */
  verify?: DirectVerify;
  /** The dispatch rows this step bought, for the outcome's `dispatches`. */
  dispatches?: DispatchUsageRow[];
}

/** The seat's budget role in the arms' and trace's words. */
const DIRECT_ROLE = "direct";

/**
 * Run the direct attempt: dispatch, fold, ask the head's own gate.
 *
 * Infrastructure that means "no work happened at all" (no tree, no commit to compare against) comes
 * back as a fall-through with a reason rather than a throw, because the answer to that is the spec
 * path and not a handback. A fold that could not account for the tree is likewise a fall-through:
 * the run has not lost anything it had.
 */
export async function runDirectAttempt(
  ctx: DirectCtx,
  deps: DirectStepDeps,
  wt: string,
  headBefore: string,
  /** The contract the attempt is made against — the accessor's answer, the same object every later
   *  step is graded on. The direct attempt reads ONLY its problem text and criteria. */
  spec: import("./lean/spec.ts").PiSpec,
): Promise<DirectVerdict> {
  const rows: DispatchUsageRow[] = [];
  const fell = (reason: string): DirectVerdict => ({
    kind: "fell-through",
    reason,
    ...(rows.length === 0 ? {} : { dispatches: rows }),
  });
  // Asked BEFORE anyone is bought. The edge that entered `direct` already billed the round this
  // visit is running, so `buildAttempts` at or over the cap means the run has no round left to pay
  // a child with — buying one here would spend a dispatch the table never billed.
  if (deps.buildAttempts >= deps.maxBuildAttempts)
    return fell(
      `${DIRECT_FELL_PURSE} (${String(deps.buildAttempts)} of ${String(deps.maxBuildAttempts)})`,
    );
  // The config read is the source-only rule's own source: `verify.testDir` / `testDirs` /
  // `testGlob` are what tell the fold which bytes are a test. An unreadable `.pi/work.json` is
  // therefore NOT "no test location configured" — that reading would loosen the rule exactly when
  // the project's own config went unreadable. The read is asked before anyone is bought, so this
  // refusal costs the run no child and discards nothing: the run takes the spec route, which reads
  // the same config through its own seam.
  const config = await deps
    .configure()
    .then((c) => ({ ok: true as const, config: c }))
    .catch((err: unknown) => {
      trace(`lean/direct: the base config could not be read (${(err as Error).message})`);
      return { ok: false as const };
    });
  if (config.ok === false) return fell(DIRECT_FELL_CONFIG);
  let prompt = directPrompt({
    issue: ctx.issue,
    spec,
    worktree: wt,
    ...(config.config.testRunner === undefined ? {} : { testRunner: config.config.testRunner }),
    ...(deps.issueBody === undefined ? {} : { issueBody: deps.issueBody }),
  });
  const fence = directWriteFence(wt, ctx.repoRoot, ctx.issue);

  // One child, and at most one re-buy after a ceiling stop — the same rule `build` runs by, read
  // from the SAME counter the table bills (`lean/build.ts`: `max(0, cap - dispatched - 1)`), so
  // this step cannot spend a round it was not billed. `buildAttempts` counts DISPATCHES the table
  // has already charged, and the edge that entered `direct` charged this visit's own child — that
  // `+1` is the whole rule: without it a visit the table entered one round under the cap buys a
  // second child the run has no round left to pay for. Only a child that ANSWERED is kept: the
  // ceiling that ended an earlier one is settled here (the re-buy), and the handler's question is
  // whether a seat was bought, which the dispatch rows already answer.
  const retriesAllowed = Math.max(0, deps.maxBuildAttempts - deps.buildAttempts - 1);
  // What the newest child's own arming said ended it. The re-buy path breaks out of the loop having
  // armed the child it stopped on, so `fired` is read from THAT arming and kept: asking a fresh
  // arming about a child it never armed is how a stop goes unseen.
  let firedOnChild: BudgetFired | undefined;
  let lengthRebought = false;
  let emptyRetried = false;
  for (let tries = 0; ; tries++) {
    const budget = deps.arm(config.config.buildRow);
    const result = await deps.dispatch(
      { role: "developer", prompt, cwd: wt },
      { writeFence: fence, ...budget.opts, extraArgs: ["--no-skills"] },
    );
    rows.push(dispatchUsageRow(result));
    firedOnChild = budget.fired(result);
    if (firedOnChild !== undefined) {
      // A ceiling-stopped child is re-bought once, and only while the table still has a round to
      // pay for it. Its work rides forward on the commit this step's fold makes: the fold reads the
      // TREE, not the child's reply, so a stopped child's bytes are kept exactly as an answered
      // child's are, and `review` is the first to judge them.
      if (tries >= retriesAllowed) break;
      trace(`lean/direct: child stopped on its ${firedOnChild.limit} ceiling — re-buying once`);
      continue;
    }
    // A child cut at its output cap before it changed anything is re-bought once with a note
    // (`lean-direct-length-rebuy.ts`); one that wrote is kept, because the fold reads the tree.
    if (
      leanDirectLengthRebuyEnabled() &&
      !lengthRebought &&
      result.stopReason === "length" &&
      tries < retriesAllowed &&
      (await changedSource(deps.exec, wt, headBefore, config.config.verify)) === 0
    ) {
      trace("lean/direct: child was cut at its output cap with an unchanged tree — re-buying once");
      prompt = `${prompt}\n${LENGTH_REBUY_NOTE}`;
      lengthRebought = true;
      continue;
    }
    // A child whose reply was thinking only — no text, no tool call (`collapseEvents` marks it
    // `thinkingOnly`) — and no source change made no decision: it is a dead dispatch, so the same
    // brief is dispatched once more under the same purse.
    if (
      !emptyRetried &&
      result.ok &&
      result.thinkingOnly === true &&
      result.toolUses.length === 0 &&
      (result.observedToolCalls ?? 0) === 0 &&
      tries < retriesAllowed &&
      (await changedSource(deps.exec, wt, headBefore, config.config.verify)) === 0
    ) {
      trace(
        `lean/direct: empty completion (thinking only, stop ${String(result.stopReason)}) — dispatching it once more`,
      );
      emptyRetried = true;
      continue;
    }
    // A child that died is not a verdict on the work: the fold below keeps what it wrote, and
    // `review` judges the result. A child that died WITHOUT writing anything folds to nothing and
    // falls through, which is the same answer an empty reply gets.
    break;
  }

  const fold = await normaliseDirectBuild({
    exec: deps.exec,
    wt,
    repoRoot: ctx.repoRoot,
    // The DERIVED branch, never the raw record field. See `DirectCtx.run`.
    branch: ctx.run.branch,
    headBefore,
    attempt: deps.buildAttempts + 1,
    issue: ctx.issue,
    verify: config.config.verify,
    ...(config.config.protectedPaths === undefined
      ? {}
      : { protected: config.config.protectedPaths }),
  }).catch(async (err: unknown) => {
    trace(`lean/direct: the fold could not account for the tree (${(err as Error).message})`);
    // `specify` starts from this commit too, but it reads the ticket first. A refusal there would leave the
    // child's own commits on the branch, and a later start refuses over work no remote has.
    await resetWorktreeToBase(deps.exec, wt, headBefore, ctx.run.branch).catch((e: unknown) => {
      trace(`lean/direct: the tree could not be put back (${(e as Error).message})`);
    });
    return undefined;
  });

  if (fold === undefined || fold.files.length === 0)
    return fell(
      fold === undefined
        ? DIRECT_FELL_NO_HEAD
        : emptyRetried
          ? `${DIRECT_FELL_EMPTY} (${DIRECT_EMPTY_RETRIED})`
          : DIRECT_FELL_EMPTY,
    );

  const head = await deps
    .exec("git", { argv: ["rev-parse", "HEAD"], cwd: wt, timeout: 30_000, maxBuffer: 1024 * 1024 })
    .then((r) => (r?.stdout ?? "").trim())
    .catch(() => "");
  if (!/^[0-9a-f]{40}$/.test(head) || head === headBefore) return fell(DIRECT_FELL_NO_HEAD);
  // The proof reviewer may be bought here, at the head, to run beside the gate; never awaited.
  const earlyReview = deps.startEarly?.(head, deps.issueBody);

  // The head's own gate, as telemetry. It never routes, and it never throws at the caller: an
  // infra throw from inside it is recorded as one named refusal, because a head that was already
  // red at the base is worth a reviewer's eyes and costs the run no builder round.
  let verify: DirectVerify;
  try {
    // The review reserve plus half the room above the review's stop line rides on top of the
    // allowance (#2760): a gate the deadline cuts still leaves publish and the proof review room to
    // run, so the head ships reviewed.
    verify = await directVerifyOutcome(
      { ...ctx, reserveMs: directGateReserveMs(ctx.run.deadlineMs, ctx.now()) },
      deps.verifyDeps ?? directVerifyDeps(),
    );
  } catch (err) {
    verify = {
      verdict: "unknown",
      reason: `direct verify (telemetry only): the gate could not run (${(err as Error).message})`,
    };
  }
  if (earlyReview !== undefined) verify = { ...verify, earlyReview };
  trace(`lean/direct: delivered ${head.slice(0, 8)} (${verify.verdict} on its own gate)`);
  return {
    kind: "delivered",
    head,
    verify,
    ...(rows.length === 0 ? {} : { dispatches: rows }),
  };
}

/** How many changed paths since `headBefore` the direct fold would keep as source; -1 unreadable. */
async function changedSource(
  exec: DirectStepDeps["exec"],
  wt: string,
  headBefore: string,
  verify: Parameters<typeof directTestFileProblem>[1],
): Promise<number> {
  try {
    const roots = await directSourceRoots(exec, wt, headBefore, verify);
    const changed = await changedSet(exec, wt, headBefore);
    return changed.filter((rel) => directTestFileProblem(rel, verify, roots) === undefined).length;
  } catch {
    return -1;
  }
}

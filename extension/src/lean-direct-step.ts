import path from "node:path";
import { runAttempts } from "./lean-direct-attempts-step.ts";
import type { AttemptsRecord } from "./lean-direct-attempts.ts";
import { directFold } from "./lean-direct-fell-fold.ts";
import type { DirectFellCause, DirectFoldOutcome } from "./lean-direct-fell-fold.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { directGateFixPrompt, directGateFixSkip } from "./lean-direct-gate-fix-prompt.ts";
import { directGateReserveMs, gateClock, gateWasCut } from "./lean-direct-gate-wall.ts";
import { LENGTH_REBUY_NOTE, leanDirectLengthRebuyEnabled } from "./lean-direct-length-rebuy.ts";
import { directPrompt } from "./lean-direct-prompt.ts";
import { directVerifyDeps, directVerifyOutcome } from "./lean-direct-verify.ts";
import type { DirectVerify } from "./lean-direct-verify.ts";
/**
 * lean-direct-step — the `direct` step: one plain build at the issue, before any oracle exists.
 *
 * The run reaches this step from `ready` when the mode is on. One dispatch is all it is: the seat
 * sees the problem statement and the criteria, has no frozen tests to satisfy and no
 * `report_blocked` valve (both belong to a seat formed around a test contract — see `lean-direct-prompt.ts`). Whatever the child leaves is folded into one commit under the
 * source-only rule (`lean-direct-fold.ts`), and the fold's own verify pass is asked as TELEMETRY
 * (`lean-direct-verify.ts`), because a head that was already red at the base must not be discarded
 * and must not bill a builder.
 *
 * The verdict is two answers and nothing else:
 *
 *   - **delivered** — the fold made a commit whose head differs from the one the step started at.
 *     The run goes review-ward with that head; `review` is the first verdict it is judged by.
 *   - **fell-through** — the fold kept nothing (an empty answer, a child that only wrote tests).
 *     The run hands back as `direct-empty`; no later step stands in for the empty attempt.
 *
 * `fell-through` is never a fault, and a refusal never turns a delivered head back: a child that
 * died with work on the tree still delivers, because the fold keeps what it can and `review`
 * judges. A budget stop is handled HERE rather than routed — the seat is re-bought at most once,
 * under the same arms `build` uses, exactly as `build` re-buys its own ceiling-stopped child — and
 * the cap the run's build ceiling names is honoured before that second child goes out, so this step
 * can never spend a round the table has not billed. A verdict that carries no commit is a
 * fall-through, never an error: the spec path is the answer to "the direct attempt produced
 * nothing", and it is still there.
 *
 * One thing a red gate does buy: when the head's own gate is red on tests that PASSED at the run's base
 * ({@link DirectVerify.newlyFailing} — the roster's own set, and the single oracle for "the run's
 * change"), the seat that wrote the change is given ONE round on the same worktree before the head
 * ships, and the gate is re-run at the head that round leaves ({@link DIRECT_GATE_FIX_ROUNDS}). A red the
 * roster cannot name still buys that round when one project tier passed at the base and failed here — the
 * tier's own tail leads the brief. A red of any other kind — an unexplained one, an `unknown`, a gate the
 * clock cut — buys nobody. The round counts against the same build purse as the attempt itself, its bytes ride the
 * step's own fold, and publish stays the first push.
 */
import { changedSet } from "./lean/build-git.ts";
import type { BuildDispatch } from "./lean/build-types.ts";
import type { BuildExec } from "./lean/build-types.ts";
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
  /** Every command the project's checks run, for what a change may not steer (`steersChecks`). */
  checkCommands?: readonly string[];
  /** The project's configured protected globs. */
  protectedPaths?: readonly string[];
  /** The project's test location, for the source-only rule. */
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string };
  /** The run's `build` budget row, as the loader validated it (see `lean/config.ts`): the arms
   *  this step's child is bought with. */
  buildRow?: Partial<Record<"turns" | "tokens" | "minutes", number>>;
  /** `lean.direct` is `attempts`: the step is `lean-direct-attempts-step.ts`. */
  attempts?: boolean;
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

/**
 * How many fix rounds a red direct gate buys. ONE, deliberately: bench cells c42–c48 of #2748 had a
 * round fire on every red and help on none, so what is bought here is bounded to the one case that has
 * an oracle — the roster's own newly failing tests — and to a single round, whose head the gate re-reads
 * whatever the round says. A named constant, not a knob: the bound is the design.
 */
export const DIRECT_GATE_FIX_ROUNDS = 1;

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
   * Put the run's worktree at the base and report the path, the links it has and any caveat: the
   * provisioning primitive (`ensureSpecifyWorktreeWithProvision` in production). A dependency because the tree is the step's own precondition — a FRESH run reaches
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
  /** Which fold arm dropped the work, when a fold arm is why. The purse, config and no-head arms
   *  answer for themselves and carry no cause (`lean-direct-fell-cause.ts`). */
  fellCause?: DirectFellCause;
  /** The direct gate's own reading of the head it delivered. */
  verify?: DirectVerify;
  /** The dispatch rows this step bought, for the outcome's `dispatches`. */
  dispatches?: DispatchUsageRow[];
  /** The `attempts` mode's record, when that mode ran the step. */
  attempts?: AttemptsRecord;
}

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
  // The fold arm's cause, assigned once the attempt's fold has run — it is the one place the fold
  // report still exists. `fell()` reads it at call time, so an earlier arm's fall through (purse,
  // config) carries nothing.
  const folded: { cause?: DirectFellCause } = {};
  const fell = (reason: string): DirectVerdict => ({
    kind: "fell-through",
    reason,
    ...(folded.cause === undefined ? {} : { fellCause: folded.cause }),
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
  // Named once, past the refusal above: `foldTo` is declared below and TypeScript cannot carry the
  // narrowing of `config.ok` into it.
  const cfg = config.config;
  if (cfg.attempts === true) return runAttempts(ctx, deps, { wt, headBefore, spec, cfg });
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

  /**
   * The step's own fold, reused for the fix round: the same source-only rule, the same protected globs,
   * the same reset when the tree cannot be accounted for — see `lean-direct-fell-fold.ts`. `recordCause`
   * is the attempt's own fold only, never a fix round's, whose refusal leaves a head standing.
   */
  function foldTo(at: string, attempt: number, recordCause?: boolean): Promise<DirectFoldOutcome> {
    return directFold({
      exec: deps.exec,
      wt,
      repoRoot: ctx.repoRoot,
      // The DERIVED branch, never the raw record field. See `DirectCtx.run`.
      branch: ctx.run.branch,
      at,
      attempt,
      issue: ctx.issue,
      verify: cfg.verify,
      ...(cfg.protectedPaths === undefined ? {} : { protectedPaths: cfg.protectedPaths }),
      nonTestFilesChanged: nonTestAtFold,
      ...(recordCause === undefined ? {} : { recordCause }),
    });
  }

  /** The commit the branch holds, or `""` when git would not say. */
  function readHead(): Promise<string> {
    return deps
      .exec("git", {
        argv: ["rev-parse", "HEAD"],
        cwd: wt,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      })
      .then((r) => (r?.stdout ?? "").trim())
      .catch(() => "");
  }

  /**
   * The room the round may take: the gate's own wall, which is the tightest bound any child of this visit
   * can be held to (#2760). A round bought after the gate spent the wall would be a child dispatched into
   * a deadline that has no room left for it, so no child is bought at all.
   *
   * A cut gate has no room by definition, so the reading lives on the record it left: `wallCut` when the
   * gate's own clock stopped it, and the reason's cut marker for a leg the wall took before it answered.
   */
  function gateRoom(at: DirectVerify): number {
    if (at.wallCut === true || gateWasCut(at.reason)) return 0;
    return gateClock(
      ctx.run.deadlineMs,
      ctx.now,
      directGateReserveMs(ctx.run.deadlineMs, ctx.now()),
    ).left();
  }

  // The non-test shape of the child's work, read while the tree still holds it — the only moment a
  // fall-through can say "test files only" rather than "no source change". After the fold every test
  // path is reverted and the reading is gone. -1 (unreadable) says nothing and is not recorded.
  const nonTestAtFold = await changedSource(deps.exec, wt, headBefore, cfg.verify);

  const attempt = await foldTo(headBefore, deps.buildAttempts + 1, true);
  const fold = attempt.report;
  if (attempt.fellCause !== undefined) folded.cause = attempt.fellCause;

  if (fold === undefined || fold.files.length === 0)
    return fell(
      fold === undefined
        ? DIRECT_FELL_NO_HEAD
        : emptyRetried
          ? `${DIRECT_FELL_EMPTY} (${DIRECT_EMPTY_RETRIED})`
          : DIRECT_FELL_EMPTY,
    );

  let head = await readHead();
  if (!/^[0-9a-f]{40}$/.test(head) || head === headBefore) return fell(DIRECT_FELL_NO_HEAD);

  // The head's own gate, as telemetry and as the one reader of "whose red is this". It never routes and
  // it never throws at the caller: an infra throw from inside it is recorded as one named refusal,
  // because a head that was already red at the base is worth a reviewer's eyes and costs the run no
  // builder round. A red the roster calls the run's own buys one fix round below.
  const askGate = async (): Promise<DirectVerify> => {
    try {
      // The review reserve plus half the room above the review's stop line rides on top of the
      // allowance (#2760): a gate the deadline cuts still leaves publish and the proof review room to
      // run, so the head ships reviewed.
      return await directVerifyOutcome(
        { ...ctx, reserveMs: directGateReserveMs(ctx.run.deadlineMs, ctx.now()) },
        deps.verifyDeps ?? directVerifyDeps(),
      );
    } catch (err) {
      return {
        verdict: "unknown",
        reason: `direct verify (telemetry only): the gate could not run (${(err as Error).message})`,
      };
    }
  };
  let verify = await askGate();
  trace(`lean/direct: delivered ${head.slice(0, 8)} (${verify.verdict} on its own gate)`);

  // ONE fix round, bought on the roster's own newly failing tests — the tests that passed at the run's
  // base and fail here — or, when no test changed colour to be named, on the one project tier the base
  // passed and this head failed. Every other red (a failure the base never observed, an `unknown`, a gate
  // the clock cut, a head with no commit the gate judged) is
  // disclosed and ships as it always did: a round bought on a red nobody can name is the #2748 lesson.
  // The purse rule is the step's own: the table billed this visit's child, so a round is worth buying
  // only while a round is left, and the round is dispatched under the arms the attempt's child carried.
  // The bound that caps the round is the named constant itself: the mutant that removes the round
  // (`lib/lean-direct-fix-mutants.ts`) edits this loop's condition and nothing else.
  for (let round = 0; round < DIRECT_GATE_FIX_ROUNDS; round++) {
    // The cut is read once, here, so a wall refusal has one site: `directGateFixSkip` is handed the answer
    // rather than reading the flag itself, and `gateRoom` is the only other reader of the same two fields.
    const cut = verify.wallCut === true || gateWasCut(verify.reason);
    const skip = directGateFixSkip(verify, cut);
    if (skip !== undefined) {
      if (verify.verdict === "red") trace(`lean/direct: no fix round — the head's gate ${skip}`);
      break;
    }
    if (rows.length >= Math.max(0, deps.maxBuildAttempts - deps.buildAttempts)) {
      trace("lean/direct: no fix round — the run's build purse has no attempt left");
      break;
    }
    // The gate's clock is the round's room too: a round bought with none left would be a child the run
    // cannot pay for, so the gate wall is read before anyone is dispatched.
    if (gateRoom(verify) <= 0) {
      trace("lean/direct: no fix round — the gate's wall has no room left for a child");
      break;
    }
    const ids = verify.newlyFailing ?? [];
    trace(
      `lean/direct: fix round on ${String(ids.length)} newly failing test(s) at ${head.slice(0, 8)}`,
    );
    const budget = deps.arm(cfg.buildRow);
    const result = await deps.dispatch(
      {
        role: "developer",
        prompt: directGateFixPrompt({
          issue: ctx.issue,
          worktree: wt,
          head,
          ...(cfg.testRunner === undefined ? {} : { testRunner: cfg.testRunner }),
          ids,
          truncated: verify.newlyFailingTruncated === true,
          ...(verify.tierRed === undefined ? {} : { tierRed: verify.tierRed }),
          reason: verify.reason,
        }),
        cwd: wt,
      },
      { writeFence: fence, ...budget.opts, extraArgs: ["--no-skills"] },
    );
    rows.push(dispatchUsageRow(result));
    // The round's bytes are folded by the step's OWN rule and committed by it — never pushed. Publish is
    // the first push of this branch, and a round that wrote nothing leaves the delivered head as it was.
    // The head is read back from git rather than trusted from the report: the re-gate must be taken AT it.
    const at = (await foldTo(head, deps.buildAttempts + 1 + rows.length)).report?.files.length
      ? await readHead()
      : "";
    if (at === "" || at === head) {
      trace("lean/direct: the fix round left no new commit — delivering the attempt's head");
      break;
    }
    // The gate is re-run at the head that ships, and its reading REPLACES the step's: certification,
    // publish and the proof review are then judged on the verdict of the bytes they act on, never on the
    // verdict of a commit the branch no longer holds. Green ships as it always did; still red ships a
    // draft, and no second round is bought.
    head = at;
    verify = await askGate();
    trace(`lean/direct: fix round delivered ${at.slice(0, 8)} (${verify.verdict} on its own gate)`);
  }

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

/**
 * lean-direct-handler — the engine's `direct` step: read the tree, run the attempt, write the verdict.
 *
 * `lean-direct-step.ts` holds the algorithm (dispatch, fold, telemetry gate). Before a child is bought
 * this file checks the base commit's fast tier, so a confirmed baseline-red falls through without one.
 * This file holds the two things only the engine can supply: the contract the attempt is made against,
 * re-read through the SAME accessor every later step uses, and the record fields the outcome carries. Nothing here
 * decides where the run goes — `machine.ts` reads `kind` and routes.
 *
 * The step THROWS only for infrastructure that leaves no tree to fall through from: an unsafe ref, a
 * HEAD git could not name, or a tree it could not put at the base. A MISSING tree is not one of those —
 * it is created by the provisioning primitive (`ensureSpecifyWorktreeWithProvision`), because the machine
 * routes `ready + ok` straight here.
 * The branch the tree is put on is the DERIVED one, `specifyBranch(run.branch, issue)`, as every sibling
 * step reads it: a fresh run's record carries no branch at all (`newRun` seeds `""`, and no step fills it
 * in before this one), so an assertion on the raw field refuses a run that did nothing wrong.
 * Every "the attempt bought nothing" answer — an empty reply, a child that only wrote tests, a child its
 * own ceiling stopped with nothing kept — comes back as `fell-through`, which is the route the run took
 * before this step existed.
 *
 * The step is billed as one build round: `machine.ts` spends `buildAttempts` on the edge that entered
 * `direct`, because a developer went on the wire. The finisher and the gate-fix child are not billed again
 * (`lean-direct-step.ts`).
 */
import { execWithSignal } from "./exec-cancel.ts";
import { execp } from "./exec.ts";
import { preDispatchBaseVerify } from "./lean-direct-base-verify.ts";
import { DIRECT_FELL_KILLED, directKilled } from "./lean-direct-cancel.ts";
import { ciFailure } from "./lean-direct-ci-failure.ts";
import { buildDirectVerify } from "./lean-direct-fields.ts";
import { directGateReserveMs } from "./lean-direct-gate-wall.ts";
import { assertDeliveredHead, directRepairVisit, runDirectRepair } from "./lean-direct-repair.ts";
import { DIRECT_FELL_EMPTY, runDirectAttempt } from "./lean-direct-step.ts";
import type { DirectStepDeps } from "./lean-direct-step.ts";
import { buildDirectTakenBack } from "./lean-direct-taken-back.ts";
import { directVerifyDeps } from "./lean-direct-verify.ts";
import { armsStepBudget, stepDispatchArms } from "./lean-step-bound.ts";
import { runTicketReviewRound, ticketReviewDisclosure } from "./lean-ticket-review.ts";
import { isUnprepared, noRunnerReason, runConfig } from "./lean-unprepared.ts";
import { headSha } from "./lean/build-git.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { leanChildOpts } from "./lean/child-opts.ts";
import { loadWorkConfig, protectedPathsOf } from "./lean/config.ts";
import type { Budget } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import { fetchIssueBody } from "./lean/io.ts";
import { closeVisit, openVisit, restoreWork, saveInterrupted } from "./lean/keep-work.ts";
import { MAX_BUILD_ATTEMPTS } from "./lean/machine.ts";
import { rereadSpec } from "./lean/spec-for.ts";
import { SpecifyResetError } from "./lean/specify-reset.ts";
import {
  ensureSpecifyWorktreeWithProvision,
  specifyBranch,
  specifyWorktreePath,
} from "./lean/specify-tree.ts";
import type { Outcome } from "./lean/state.ts";
import type { VerifyExec } from "./lean/verify-types.ts";
import { spawnSpecialist } from "./spawn.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchSpec } from "./types.ts";
import { handoffDispatchTimeoutMs } from "./work-driver-handoff.ts";
import { verifyHostEnv } from "./work-driver-verify-cmd.ts";
import { assertSafeRef } from "./worktree-loss.ts";

/** The minutes a `build` row's ceiling names, in ms — the bound the direct child is armed with. */
const MINUTE_MS = 60_000;

/**
 * The `direct` step. Returns `delivered` | `fell-through`, which is `no-runner` on an unprepared run
 * (`lean-unprepared.ts`); THROWS on infrastructure (an unsafe ref, a
 * HEAD git could not name, a tree it could not put at the base) because there is no tree to fall through
 * from. A tree that is simply MISSING is created, not a fault.
 */
export async function directOutcome(ctx: HandlerCtx, deps: DirectStepDeps): Promise<Outcome> {
  const killed = (): boolean => directKilled(ctx.signal);
  if (killed()) return { kind: "fell-through", reason: DIRECT_FELL_KILLED };
  // Keep the branch refusal ahead of any project command, just as the unwrapped step has it.
  try {
    assertSafeRef(specifyBranch(ctx.run.branch, ctx.issue));
  } catch (err) {
    throw new Error((err as Error).message);
  }
  // A repair must still be at its delivered head before a red base can park the run.
  const repair = directRepairVisit(ctx.steps, ctx.stepKey);
  if (repair !== undefined)
    await assertDeliveredHead(
      deps,
      repair,
      specifyBranch(ctx.run.branch, ctx.issue),
      specifyWorktreePath(ctx.repoRoot, ctx.issue),
    );
  // The pre-check and the attempt share ONE base-config read, including a rejection.
  let configurePromise: ReturnType<DirectStepDeps["configure"]> | undefined;
  const configure = () => {
    configurePromise ??= deps.configure();
    return configurePromise;
  };
  const base =
    deps.buildAttempts >= deps.maxBuildAttempts
      ? {
          status: "skipped" as const,
          runs: 0,
          seconds: 0,
          reason: "direct base fast check skipped: no build round remains",
        }
      : await preDispatchBaseVerify({
          repoRoot: ctx.repoRoot,
          issue: ctx.issue,
          baseSha: ctx.run.baseSha,
          deadlineMs: ctx.run.deadlineMs,
          // The pre-check is part of the direct step's work: leave the same gate/review reserve
          // that the children and the head gate are armed against, or a slow green probe can buy
          // the finisher no room at all.
          deadlineReserveMs: directGateReserveMs(ctx.run.deadlineMs, ctx.now()),
          now: ctx.now,
          notConfigured: isUnprepared(ctx.steps),
          exec: execWithSignal(
            (deps.verifyDeps?.exec ?? deps.exec) as VerifyExec,
            ctx.signal,
          ) as VerifyExec,
          loadConfig: async () => {
            const c = await configure();
            return {
              verify: {
                ...c.verify,
                testDirs: c.verify.testDirs === undefined ? undefined : [...c.verify.testDirs],
              },
            };
          },
          ...(deps.verifyDeps?.timeoutMs === undefined
            ? {}
            : { timeoutMs: deps.verifyDeps.timeoutMs }),
        });
  if (killed())
    return {
      kind: "fell-through",
      reason: DIRECT_FELL_KILLED,
      directBaseVerify: base,
    };
  if (base.parked === true)
    return { kind: "fell-through", reason: base.reason, directBaseVerify: base };
  const outcome = await directOutcomeWithoutBase(ctx, { ...deps, configure });
  return { ...outcome, directBaseVerify: base };
}

async function directOutcomeWithoutBase(ctx: HandlerCtx, deps: DirectStepDeps): Promise<Outcome> {
  const { repoRoot, issue } = ctx;
  const killed = (): boolean => directKilled(ctx.signal);
  const killedOutcome = (): Outcome => ({ kind: "fell-through", reason: DIRECT_FELL_KILLED });
  if (killed()) return killedOutcome();
  // The branch the run is ON, derived the way every sibling step derives it: `run.branch` is "" on a
  // fresh run, because no step before `direct` fills it.
  const branch = specifyBranch(ctx.run.branch, issue);
  try {
    assertSafeRef(branch);
  } catch (err) {
    throw new Error((err as Error).message);
  }
  const repair = directRepairVisit(ctx.steps, ctx.stepKey);
  if (repair !== undefined) {
    const { spec, body } = await rereadSpec(
      () => fetchIssueBody(repoRoot, issue),
      ctx.run,
      (m) => new Error(m),
    );
    const repaired = await runDirectRepair(ctx, deps, repair, { spec, body });
    return killed() ? killedOutcome() : repaired;
  }
  // The tree, put at the run's base BEFORE the attempt's starting commit is read: `headBefore` is what
  // the fold diffs against and what a delivered head must DIFFER from, so a head read off a tree nobody
  // provisioned is not the commit the attempt started from. Provisioning is the one primitive, so a fresh run and a re-entered one get the same tree: created at the base, or an owned
  // leftover reset to it, with the dependency links rebuilt. `allowAheadOfBase` is what makes a tree the
  // previous visit left on the run's branch safe to adopt rather than a directory to refuse.
  const { wt, resumed } = await provisionTree(deps, ctx, branch);
  if (killed()) return killedOutcome();
  // The commit the attempt starts from, read before its child touches anything: a delivered head
  // must DIFFER from it, and a head read afterwards cannot say what the child changed.
  const headBefore = await headSha(deps.exec, wt);
  if (killed()) return killedOutcome();

  // The contract, through the accessor every later step reads: an authored block on the issue, or
  // the derived one the record holds. An unread body or unusable contract is infrastructure — the
  // same rule `build` applies, for the same reason: building against an unread spec is fiction.
  const { spec, body } = await rereadSpec(
    () => fetchIssueBody(repoRoot, issue),
    ctx.run,
    (m) => new Error(m),
  );

  if (killed()) return killedOutcome();
  const notConfigured = isUnprepared(ctx.steps);
  const verdict = await runDirectAttempt(
    {
      repoRoot,
      issue,
      exec: deps.exec,
      now: ctx.now,
      signal: ctx.signal,
      run: {
        branch,
        baseSha: ctx.run.baseSha,
        deadlineMs: ctx.run.deadlineMs,
        notConfigured,
        resumed,
      },
    },
    // The issue text: `problem` can be one clipped sentence, and the proof reviewer judges by the whole.
    { ...deps, issueBody: body },
    wt,
    headBefore,
    spec,
  );
  if (verdict.reason === DIRECT_FELL_KILLED || killed())
    return {
      kind: "fell-through",
      reason: DIRECT_FELL_KILLED,
      ...(verdict.dispatches === undefined ? {} : { dispatches: verdict.dispatches }),
    };
  await closeVisit(deps.exec, wt, issue);
  // Children that could not run are the engine's crash to report, with what was spent on them.
  if (verdict.died !== undefined)
    throw Object.assign(verdict.died, { dispatches: verdict.dispatches });

  // The protected paths the folds took back, on either verdict (#3269).
  const tb = buildDirectTakenBack(verdict.takenBack ?? []);
  const takenBack = tb === undefined ? {} : { directTakenBack: tb };
  if (verdict.kind === "fell-through")
    return {
      // The test runner this run does not have.
      ...(notConfigured
        ? { kind: "no-runner", reason: noRunnerReason(verdict.reason ?? DIRECT_FELL_EMPTY) }
        : { kind: "fell-through", reason: verdict.reason }),
      // The fold-arm cause, when a fold arm is why — the handback's reader for it lives in
      // `lean-handback-cause.ts`.
      ...(verdict.fellCause === undefined ? {} : { directFellCause: verdict.fellCause }),
      ...takenBack,
      ...(verdict.dispatches === undefined ? {} : { dispatches: verdict.dispatches }),
      ...(verdict.attempts === undefined ? {} : { attempts: verdict.attempts }),
    };

  const v = verdict.verify;
  const ticketNote =
    verdict.ticketReview === undefined ? "" : ticketReviewDisclosure(verdict.ticketReview);
  return {
    kind: "delivered",
    reason: `direct attempt delivered ${verdict.head?.slice(0, 12)} — ${v?.verdict ?? "unknown"} on its own gate${ticketNote === "" ? "" : `; ${ticketNote}`}`,
    // The commit this step's fold made. Three head fields exist on a record and each belongs to the
    // step that earned it: `verify`'s certificate, `publish`'s pushed head, and this — the commit a
    // fold made and delivered without any gate having judged it.
    directHead: verdict.head,
    ...(verdict.dispatches === undefined ? {} : { dispatches: verdict.dispatches }),
    // The direct gate's reading, recorded on THIS step as disclosure. `verifiedHead` is
    // deliberately NOT set: that field is the land gate's certificate and only `verify` issues it.
    ...(v === undefined ? {} : { directVerify: buildDirectVerify(v) }),
    ...(verdict.ticketReview === undefined ? {} : { ticketReview: verdict.ticketReview }),
    ...takenBack,
    ...(verdict.attempts === undefined ? {} : { attempts: verdict.attempts }),
    // A visit that continued an interrupted one ran no first child, so its first row is the finisher's.
    ...(resumed ? { directResumed: true as const } : {}),
  };
}

/**
 * Put the run's worktree at its base and hand back the path the attempt works in.
 *
 * A missing tree is CREATED — never a crash, because the answer to "there is no tree yet" is the tree.
 * A `problem` from provisioning is disclosure, not a verdict: the step reads it the same way (a step that
 * went ahead on an incomplete tree and said so), and this step's delivered outcome has no reason of its
 * own to carry it, so it is traced. Only a refusal — the primitive throwing, which is
 * `assertSpecifyWorktreeOwned` declining a directory it does not own, or a reset that could not prove the
 * tree got to the base — is infrastructure, and it throws with the primitive's own words rather than a
 * paraphrase of them.
 */
async function provisionTree(
  deps: DirectStepDeps,
  ctx: HandlerCtx,
  branch: string,
): Promise<{ wt: string; resumed: boolean }> {
  const { repoRoot, issue } = ctx;
  const { baseSha } = ctx.run;
  const provision = async () => {
    // A visit that never answered left its work on the tree, and the reset would take it: save it, put it back.
    const tree = await deps.ensureTree({
      repoRoot,
      issue,
      fromRef: baseSha,
      branch,
      allowAheadOfBase: true,
      beforeReset: (wt) => saveInterrupted(deps.exec, wt, issue, baseSha),
    });
    const resumed = await restoreWork(deps.exec, tree.wt, issue, baseSha, branch);
    if (resumed)
      traceWarn(`lean direct #${String(issue)}: continuing the work of an interrupted visit`);
    else await openVisit(deps.exec, tree.wt, issue, baseSha);
    return { ...tree, resumed };
  };
  const prepared = await provision().catch((err: unknown) => {
    throw new Error(
      err instanceof SpecifyResetError
        ? err.message
        : `could not prepare the worktree for the direct attempt: ${(err as Error).message}`,
    );
  });
  if (prepared.problem !== undefined)
    traceWarn(`lean direct #${String(ctx.issue)}: tree caveat — ${prepared.problem}`);
  return prepared;
}

/** The least room each of the two children needs; with less, the first child gets all of it. */
const MIN_CHILD_MS = 5 * MINUTE_MS;

/** The run with its host deadline moved so that `share` of a child's room is left. The room is what the
 *  deadline leaves outside the handoff allowance, as `leanStepBound` reads it, so the allowance is not shared. */
export function sharedDeadline(ctx: HandlerCtx, share: number): HandlerCtx {
  const { deadlineMs } = ctx.run;
  if (deadlineMs === undefined || share === 1) return ctx;
  const floor = ctx.now() + handoffDispatchTimeoutMs();
  const room = (deadlineMs - floor) * share;
  const then = ctx.now() + room;
  const rest = deadlineMs - then - directGateReserveMs(deadlineMs, then);
  if (Math.min(room, rest) < MIN_CHILD_MS) return ctx;
  return { ...ctx, run: { ...ctx.run, deadlineMs: Math.round(floor + room) } };
}

/** The step's dependencies in production form: the seams the other steps use, wired for this run. */
export function directDeps(headless: boolean, repoRoot: string, ctx: HandlerCtx): DirectStepDeps {
  return {
    exec: (cmd: string, o?: Parameters<BuildExec>[1]) => execp(cmd, o ?? {}),
    ensureTree: (o) => ensureSpecifyWorktreeWithProvision(execp, o),
    dispatch: (spec: DispatchSpec, o: Parameters<DirectStepDeps["dispatch"]>[1]) =>
      spawnSpecialist(spec, {
        sessionRepoRoot: repoRoot,
        writeFence: o.writeFence,
        extraArgs: o.extraArgs,
        // Forwarded so the ceiling binds the child: `budgetTurns` is the turns ceiling the
        // budget-progress steer counts down from, and the grace beside the bound keeps a
        // deadline-derived bound from killing a full grace late — the same arms `build` forwards.
        childBoundMs: o.childBoundMs,
        childBoundGraceMs: o.childBoundGraceMs,
        signal: o.signal,
        onProgress: o.onProgress,
        budgetTurns: o.budgetTurns,
        ...(o.stall === undefined ? {} : { stall: o.stall }),
        // The budget's kill goes through `killProcessTree`, which only reaches the child's tool
        // tree when the child leads its own group.
        processGroup: true,
        ...leanChildOpts(headless),
      }),
    buildAttempts: ctx.run.counters.buildAttempts,
    maxBuildAttempts: MAX_BUILD_ATTEMPTS,
    verifyDeps: directVerifyDeps(),
    ciFailure: (head) =>
      ciFailure(
        async (cmd) =>
          (
            await execp(cmd, {
              cwd: repoRoot,
              timeout: 60_000,
              maxBuffer: 64 * 1024 * 1024,
              env: verifyHostEnv(),
            })
          ).stdout,
        head,
      ),
    review: (request) =>
      runTicketReviewRound({
        ...request,
        repoRoot,
        ledgerCwd: specifyWorktreePath(repoRoot, ctx.issue),
        issue: ctx.issue,
        exec: execp,
        headless,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      }),
    // The config is read ONCE per visit, at the run's base commit: one read arms the child, names
    // the protected globs, quotes the runner and locates the project's tests, so the prompt's rule
    // and the fold's rule cannot disagree about what counts as a test in this project.
    configure: () =>
      loadWorkConfig(execp, repoRoot, ctx.run.baseSha).then((read) => {
        const c = runConfig(ctx.steps, read);
        return {
          buildRow: c.budgets.build,
          ...(c.verify.test === undefined ? {} : { testRunner: c.verify.test }),
          checkCommands: Object.values(c.verify).filter((v) => typeof v === "string"),
          protectedPaths: protectedPathsOf(c),
          ...(c.lean?.direct === "attempts" ? { attempts: true } : {}),
          verify: {
            ...(c.verify.fast === undefined ? {} : { fast: c.verify.fast }),
            ...(c.verify.full === undefined ? {} : { full: c.verify.full }),
            ...(c.verify.tierMinutes === undefined ? {} : { tierMinutes: c.verify.tierMinutes }),
            ...(c.verify.testDir === undefined ? {} : { testDir: c.verify.testDir }),
            ...(c.verify.testDirs === undefined ? {} : { testDirs: c.verify.testDirs }),
            ...(c.verify.testGlob === undefined ? {} : { testGlob: c.verify.testGlob }),
          },
        };
      }),
    arm: (row, share = 1) =>
      armsStepBudget(
        row as Budget | undefined,
        stepDispatchArms(sharedDeadline(ctx, share), (row?.minutes ?? 0) * MINUTE_MS, "direct"),
      ),
  };
}

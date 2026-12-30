import path from "node:path";
import { runAttempts } from "./lean-direct-attempts-step.ts";
import type { AttemptsRecord } from "./lean-direct-attempts.ts";
import { directFold } from "./lean-direct-fell-fold.ts";
import type { DirectFellCause, DirectFoldOutcome } from "./lean-direct-fell-fold.ts";
import { changedSourceCount } from "./lean-direct-fold.ts";
import { directGateFixPrompt, directGateFixSkip } from "./lean-direct-gate-fix-prompt.ts";
import { directGateReserveMs, gateClock, gateWasCut } from "./lean-direct-gate-wall.ts";
import { directFinisherPrompt, directPrompt, projectProtected } from "./lean-direct-prompt.ts";
import { takenBackCollector } from "./lean-direct-taken-back.ts";
import { directVerifyDeps, directVerifyOutcome } from "./lean-direct-verify.ts";
import type { DirectVerify } from "./lean-direct-verify.ts";
import { type TicketReviewRecord, reviewDirect } from "./lean-ticket-review.ts";
/**
 * lean-direct-step — the `direct` step: a first developer child, a finisher, one fold, one telemetry gate.
 *
 * Two developer children work in the run's own worktree, which provisioning has put at the base: the first
 * from the brief, then a finisher that takes over whatever the first left (`lean-direct-prompt.ts`). The
 * finisher runs when the clock has room, even after a first child that died or was cut. The
 * tree as it stands is folded once, after both, under the source-only rule (`lean-direct-fold.ts`), then
 * judged by the telemetry gate, and one gate-fix round may follow a red the roster can name.
 *
 * The verdict is `delivered` (the fold made a commit) or `fell-through` (neither child kept a source change).
 * A child that died with work on its tree still counts, and a finisher that lost the first child's work gives
 * it back. When nothing was kept and a child could not run, the verdict carries that error: "changed nothing"
 * is only said of children that ran. The visit bills one build round, at the edge that
 * entered `direct`; the children here are not billed again.
 */
import type { BuildDispatch } from "./lean/build-types.ts";
import type { BuildExec } from "./lean/build-types.ts";
import { lostWork, restoreWork, saveWork } from "./lean/keep-work.ts";
import type { ensureSpecifyWorktreeWithProvision } from "./lean/specify-tree.ts";
import { type BudgetArms, type DispatchUsageRow, dispatchUsageRow } from "./lean/step-budget.ts";
import { NO_HOOKS } from "./lean/submodule-reads.ts";
import { tighterBound } from "./spawn-child-bound.ts";
import { trace, traceWarn } from "./trace.ts";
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
   *  the child is bought with. */
  buildRow?: Partial<Record<"turns" | "tokens" | "minutes", number>>;
  /** `lean.direct` is `attempts`: the step is `lean-direct-attempts-step.ts`. */
  attempts?: boolean;
}

/** Why the attempt fell through, in the words the step log and the report carry. */
export const DIRECT_FELL_EMPTY = "the direct attempt kept no source change";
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

/**
 * The share of the time to the host's deadline the first child may take, so the finisher has the rest.
 * Without it one child's bound (its minutes row, or the whole room the deadline leaves) can take the
 * time the finisher needs, and the finisher would never run.
 */
export const FIRST_CHILD_TIME_SHARE = 0.6;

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
    /** The tree holds the work of a visit that never answered. */
    resumed?: boolean;
    /** The run is unprepared: its gate only compares the project's tests (`lean-unprepared.ts`). */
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
  /** Builds the arms a child is bought with, from the config row `configure` returned; `share` is the part
   *  of the time to the host's deadline it may take. */
  arm: (row: DirectConfig["buildRow"], share?: number) => BudgetArms;

  /** Rounds the table has already billed (`run.counters.buildAttempts`). */
  buildAttempts: number;
  /** Puts the run's own worktree at the base (production: `ensureSpecifyWorktreeWithProvision`). */
  ensureTree: (
    o: Parameters<typeof ensureSpecifyWorktreeWithProvision>[1],
  ) => Promise<{ wt: string; linked: string[]; problem?: string }>;
  /** The cap a run may dispatch build-shaped rounds for. */
  maxBuildAttempts: number;
  /** The issue body, for the prompt's issue section. */
  issueBody?: string;
  /** The direct gate's deps; production is `directVerifyDeps()`. */
  verifyDeps?: ReturnType<typeof directVerifyDeps>;
  /** One whole-change review round; older deps omit it and keep the old behaviour. */
  review?: import("./lean-ticket-review.ts").TicketReviewDeliveredOptions["review"];
}

/** The direct seat's write fence: the same three paths the build seat gets, rooted at `wt`. */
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
  /** The protected paths this step's folds took back (#3269), on either verdict: the record's
   *  `directTakenBack` (`lean-direct-taken-back.ts`). */
  takenBack?: string[];
  /** The error a child died of, when the attempt fell through with nothing kept. */
  died?: Error;
  /** The dispatch rows this step bought, for the outcome's `dispatches`. */
  dispatches?: DispatchUsageRow[];
  /** The `attempts` mode's record, when that mode ran the step. */
  attempts?: AttemptsRecord;
  /** The whole-change reviews and any findings left after their one fix round. */
  ticketReview?: TicketReviewRecord;
}

/**
 * Run the direct attempt: the two children, the fold, the telemetry gate.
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
  // The fold arm's cause, set once the step's fold has run; `fell()` reads it when called.
  const folded: { cause?: DirectFellCause } = {};
  // What every fold of this visit took back as protected, said on either verdict (#3269).
  const takenBack = takenBackCollector();
  const fell = (reason: string): DirectVerdict => ({
    kind: "fell-through",
    reason,
    ...(folded.cause === undefined ? {} : { fellCause: folded.cause }),
    ...takenBack.field(),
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
  // Named once, past the refusal above: `foldAt` is declared below and TypeScript cannot carry the
  // narrowing of `config.ok` into it.
  const cfg = config.config;
  if (cfg.attempts === true) return runAttempts(ctx, deps, { wt, headBefore, spec, cfg });
  const testRunner = cfg.testRunner === undefined ? {} : { testRunner: cfg.testRunner };
  const issueBody = deps.issueBody === undefined ? {} : { issueBody: deps.issueBody };
  // The project's own protected list, which every child is told beside the built-ins (#3269).
  const guard = projectProtected(cfg.protectedPaths);

  /** The first error a child died of; it is the answer when nothing was kept. */
  let died: Error | undefined;

  /** One developer child in the run's own tree. A child that throws died without an answer; what it
   *  left on the tree is still folded. False for a child that died or was cut. */
  async function child(prompt: string, share?: number, bound?: number): Promise<boolean> {
    const budget = deps.arm(cfg.buildRow, share);
    try {
      const result = await deps.dispatch(
        { role: "developer", prompt, cwd: wt },
        {
          writeFence: directWriteFence(wt, ctx.repoRoot, ctx.issue),
          ...budget.opts,
          childBoundMs: tighterBound(budget.opts.childBoundMs, bound),
          extraArgs: ["--no-skills"],
        },
      );
      rows.push(dispatchUsageRow(result));
      budget.fired(result);
      return result.ok && result.stopReason !== "length";
    } catch (err) {
      died ??= err as Error;
      traceWarn(
        `lean/direct: the child in ${wt} ended without an answer (${(err as Error).message})`,
      );
      return false;
    }
  }

  // The first child. Provisioning has put the run's tree at the base, so it starts from there. A continued
  // visit has a developer's work on the tree already, so it goes straight to the finisher.
  const brief = { issue: ctx.issue, spec, worktree: wt, ...testRunner, ...issueBody, ...guard };
  if (ctx.run.resumed !== true) await child(directPrompt(brief), FIRST_CHILD_TIME_SHARE);

  // The finisher takes over whatever the first child left, when the clock has room for it.
  // It runs whether the first child kept a change, died or was cut: the tree as it stands is what it finishes.
  let saved = false;
  let cut = false;
  if (childRoom() > 0) {
    saved = await handOver();
    cut = !(await child(directFinisherPrompt(brief)));
  } else trace("lean/direct: no finisher — the clock has no room for a second child");

  /** Fold the run's tree into one commit on `at`, with the non-test reading the cause needs. */
  async function foldAt(
    at: string,
    nonTest: number,
    recordCause?: boolean,
  ): Promise<DirectFoldOutcome> {
    const outcome = await directFold({
      exec: deps.exec,
      wt,
      repoRoot: ctx.repoRoot,
      // The DERIVED branch, never the raw record field. See `DirectCtx.run`.
      branch: ctx.run.branch,
      at,
      attempt: deps.buildAttempts + 1,
      issue: ctx.issue,
      verify: cfg.verify,
      ...(cfg.protectedPaths === undefined ? {} : { protectedPaths: cfg.protectedPaths }),
      nonTestFilesChanged: nonTest,
      ...(recordCause === undefined ? {} : { recordCause }),
    });
    takenBack.add(outcome.protectedReverted);
    return outcome;
  }

  /** The room a child may still take: the host deadline less what the gate keeps. */
  function childRoom(): number {
    const { deadlineMs } = ctx.run;
    if (deadlineMs === undefined) return Number.POSITIVE_INFINITY;
    return deadlineMs - ctx.now() - directGateReserveMs(deadlineMs, ctx.now());
  }

  /** The finisher reads the first child's work as uncommitted: a first child that committed its own work
   *  has its branch put back at the base, and every change — new files too — is staged, so `git diff HEAD`
   *  and `git status` show all of it. The same bytes are saved on a private ref; false when they were not. */
  async function handOver(): Promise<boolean> {
    const git = (argv: string[]) =>
      deps.exec("git", {
        argv: [...NO_HOOKS, ...argv],
        cwd: wt,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      });
    const head = await readHead();
    // Only a commit ON TOP of the base is undone. A history the child rewrote is left as it is: the fold
    // refuses it and falls through, as it does for any rewritten branch.
    const onBase = await git(["merge-base", "--is-ancestor", headBefore, "HEAD"]).then(
      () => true,
      () => false,
    );
    if (!onBase) return false;
    if (head !== "" && head !== headBefore)
      await git(["reset", "-q", "--soft", headBefore]).catch((err: unknown) =>
        trace(
          `lean/direct: the first child's commit could not be undone (${(err as Error).message})`,
        ),
      );
    return saveWork(deps.exec, wt, ctx.issue, headBefore).then(
      () => true,
      (err: unknown) => {
        traceWarn(`lean/direct: ${(err as Error).message}`);
        return false;
      },
    );
  }

  /** The commit the branch holds, or `""` when git would not say. */
  function readHead(): Promise<string> {
    return deps
      .exec("git", {
        argv: [...NO_HOOKS, "rev-parse", "HEAD"],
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

  // The fold of the run's tree: the children's source change, or none.
  const foldAttempt = async (): Promise<DirectFoldOutcome> =>
    foldAt(headBefore, await changedSourceCount(deps.exec, wt, headBefore, cfg.verify), true);
  const giveBack = async (): Promise<boolean> => {
    traceWarn("lean/direct: the finisher lost the first child's work — putting it back");
    return restoreWork(deps.exec, wt, ctx.issue, headBefore, ctx.run.branch);
  };
  // A finisher cut inside a `git stash` leaves the base, with whatever its test run wrote. One that ended
  // by itself is taken at its word: it may have moved the change to other files.
  if (saved && cut && (await lostWork(deps.exec, wt, ctx.issue, headBefore))) await giveBack();
  let attempt = await foldAttempt();
  // The same for a finisher that emptied the tree or moved the branch off the base.
  if (saved && !attempt.report?.files.length && (await giveBack())) {
    const again = await foldAttempt();
    if (again.report?.files.length) attempt = again;
  }
  folded.cause = attempt.fellCause;
  const fold = attempt.report;

  if (fold === undefined || fold.files.length === 0) {
    const empty = fell(fold === undefined ? DIRECT_FELL_NO_HEAD : DIRECT_FELL_EMPTY);
    return died === undefined ? empty : { ...empty, died };
  }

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
  // the clock cut, a head with no commit the gate judged) is disclosed and ships as it always did: a
  // round bought on a red nobody can name is the #2748 lesson. The round is bounded by the named constant.
  for (let round = 0; round < DIRECT_GATE_FIX_ROUNDS; round++) {
    // The cut is read once, here, so a wall refusal has one site: `directGateFixSkip` is handed the answer
    // rather than reading the flag itself, and `gateRoom` is the only other reader of the same two fields.
    const cut = verify.wallCut === true || gateWasCut(verify.reason);
    const skip = directGateFixSkip(verify, cut);
    if (skip !== undefined) {
      if (verify.verdict === "red") trace(`lean/direct: no fix round — the head's gate ${skip}`);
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
    await child(
      directGateFixPrompt({
        issue: ctx.issue,
        worktree: wt,
        head,
        ...(cfg.testRunner === undefined ? {} : { testRunner: cfg.testRunner }),
        ids,
        truncated: verify.newlyFailingTruncated === true,
        ...(verify.tierRed === undefined ? {} : { tierRed: verify.tierRed }),
        reason: verify.reason,
        ...guard,
      }),
    );
    // The round's bytes are folded by the step's OWN rule and committed by it — never pushed. Publish is
    // the first push of this branch, and a round that wrote nothing leaves the delivered head as it was.
    // The head is read back from git rather than trusted from the report: the re-gate must be taken AT it.
    const at = (await foldAt(head, -1)).report?.files.length ? await readHead() : "";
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
  let ticketReview: TicketReviewRecord | undefined;
  if (deps.review !== undefined && ctx.run.notConfigured !== true) {
    const reviewed = await reviewDirect({
      issue: ctx.issue,
      base: ctx.run.baseSha,
      head,
      verify,
      branch: ctx.run.branch,
      ...(deps.issueBody === undefined ? {} : { issueBody: deps.issueBody }),
      spec,
      review: deps.review,
      room: childRoom,
      exec: deps.exec,
      wt,
      child,
      foldAt,
      readHead,
      askGate,
      ...guard,
    });
    ({ head, verify, record: ticketReview } = reviewed);
    rows.push(...reviewed.rows);
  }
  return {
    kind: "delivered",
    head,
    verify,
    ...(ticketReview === undefined ? {} : { ticketReview }),
    ...takenBack.field(),
    ...(rows.length === 0 ? {} : { dispatches: rows }),
  };
}

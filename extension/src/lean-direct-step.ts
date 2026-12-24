import path from "node:path";
import {
  CANDIDATE_TIME_SHARE,
  DIRECT_CANDIDATES,
  candidateBranch,
  candidateName,
  candidatesDir,
  commitCandidate,
  removeCandidates,
  setTree,
} from "./lean-direct-candidates.ts";
import { directDecidePrompt } from "./lean-direct-decide-prompt.ts";
import type { DecideCandidate } from "./lean-direct-decide-prompt.ts";
import { directFold } from "./lean-direct-fell-fold.ts";
import type { DirectFellCause, DirectFoldOutcome } from "./lean-direct-fell-fold.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { directGateFixPrompt, directGateFixSkip } from "./lean-direct-gate-fix-prompt.ts";
import { directGateReserveMs, gateClock, gateWasCut } from "./lean-direct-gate-wall.ts";
import { directPrompt } from "./lean-direct-prompt.ts";
import { directVerifyDeps, directVerifyOutcome } from "./lean-direct-verify.ts";
import type { DirectVerify } from "./lean-direct-verify.ts";
/**
 * lean-direct-step — the `direct` step: three candidate attempts, one final decision, one fold.
 *
 * Three developer children run in parallel, each in its own worktree at the run's base (candidate
 * trees, `lean-direct-candidates.ts`). A child's tree is committed when the child ends, and a tree with
 * no change does not compete. If one competes, a final developer works in the run's own worktree
 * (`lean-direct-decide-prompt.ts`). Whatever the decision leaves is folded under the source-only rule,
 * then judged by the telemetry gate, and one gate-fix round may follow a red the roster can name.
 *
 * The verdict is `delivered` (the fold made a commit) or `fell-through` (no candidate competes, or the
 * decision kept no source change). A child that died with work on its tree still counts. The visit
 * bills one build round, at the edge that entered `direct`; the children here are not billed again.
 */
import { changedSet } from "./lean/build-git.ts";
import type { BuildDispatch } from "./lean/build-types.ts";
import type { BuildExec } from "./lean/build-types.ts";
import type { ensureSpecifyWorktreeWithProvision } from "./lean/specify-tree.ts";
import { type BudgetArms, type DispatchUsageRow, dispatchUsageRow } from "./lean/step-budget.ts";
import { trace } from "./trace.ts";
import { worktreePath } from "./worktree.ts";
import type { WriteFence } from "./write-fence-contract.ts";

/** What the run's base-commit config says about this project, as the step needs it. */
export interface DirectConfig {
  /** The project's `verify.test` runner template, quoted in the children's briefs. */
  testRunner?: string;
  /** The project's configured protected globs. */
  protectedPaths?: readonly string[];
  /** The project's test location, for the source-only rule. */
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string };
  /** The run's `build` budget row, as the loader validated it (see `lean/config.ts`): the arms
   *  every child of this step is bought with. */
  buildRow?: Partial<Record<"turns" | "tokens" | "minutes", number>>;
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
  /** Builds the arms one child is bought with, from the config row `configure` returned; `share` is the
   *  part of the time to the host's deadline it may take. */
  arm: (row: DirectConfig["buildRow"], share?: number) => BudgetArms;

  /** Rounds the table has already billed (`run.counters.buildAttempts`). */
  buildAttempts: number;
  /** Puts a worktree at the base: the run's own tree, or a candidate's under its `name` (production: `ensureSpecifyWorktreeWithProvision`). */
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
  /** The dispatch rows this step bought, for the outcome's `dispatches`. */
  dispatches?: DispatchUsageRow[];
}

/** A candidate that left a change: its number, branch and tree. */
type Competitor = DecideCandidate & { wt: string };

/**
 * Run the direct attempt: the candidates, the final decision, the fold, the telemetry gate.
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
  const testRunner = cfg.testRunner === undefined ? {} : { testRunner: cfg.testRunner };
  const issueBody = deps.issueBody === undefined ? {} : { issueBody: deps.issueBody };

  /** One developer child in `cwd`. `true` when it answered and no bound cut it. */
  async function child(prompt: string, cwd: string, o: { scratch?: string; share?: number } = {}) {
    const budget = deps.arm(cfg.buildRow, o.share);
    const fence = directWriteFence(cwd, ctx.repoRoot, ctx.issue);
    const writeFence = o.scratch === undefined ? fence : { ...fence, scratch: o.scratch };
    try {
      const result = await deps.dispatch(
        { role: "developer", prompt, cwd },
        { writeFence, ...budget.opts, extraArgs: ["--no-skills"] },
      );
      rows.push(dispatchUsageRow(result));
      return result.ok && budget.fired(result) === undefined;
    } catch (err) {
      trace(`lean/direct: a child in ${cwd} ended without an answer (${(err as Error).message})`);
      return false;
    }
  }

  /** One tree and one child per candidate, in parallel; each tree is committed when its child ends. */
  async function candidates(): Promise<Competitor[]> {
    const trees: { k: number; branch: string; wt: string }[] = [];
    for (let k = 1; k <= DIRECT_CANDIDATES; k++) {
      const made = await deps.ensureTree({
        repoRoot: ctx.repoRoot,
        issue: ctx.issue,
        fromRef: ctx.run.baseSha,
        branch: candidateBranch(ctx.issue, k),
        name: candidateName(ctx.issue, k),
        inCycleWorktrees: [wt],
      });
      trees.push({ k, branch: candidateBranch(ctx.issue, k), wt: made.wt });
    }
    const settled = await Promise.all(
      trees.map(async (t) => {
        await child(
          directPrompt({ issue: ctx.issue, spec, worktree: t.wt, ...testRunner, ...issueBody }),
          t.wt,
          { share: CANDIDATE_TIME_SHARE },
        );
        return (await commitCandidate(deps.exec, t.wt, headBefore)) ? t : undefined;
      }),
    );
    return settled.filter((t): t is Competitor => t !== undefined);
  }

  // Candidate trees live only through the candidates and the final child: the `finally` removes them
  // whether the child ends or a throw cuts the step short.
  let competing: Competitor[] = [];
  try {
    await removeCandidates(deps.exec, ctx.repoRoot, ctx.issue);
    competing = await candidates();
    const first = competing[0];
    if (first !== undefined) {
      // A killed visit's leftovers may be on the run's tree; the final child starts from the base.
      await setTree(deps.exec, wt, headBefore);
      const scratch = worktreePath(ctx.repoRoot, candidatesDir(ctx.issue));
      const decided = await child(
        directDecidePrompt({
          issue: ctx.issue,
          spec,
          worktree: wt,
          scratch,
          candidates: competing,
          ...testRunner,
          ...issueBody,
        }),
        wt,
        { scratch },
      );
      // A final child that was cut off, or kept no source, decided nothing: the first candidate ships.
      if (!decided || (await changedSource(deps.exec, wt, headBefore, cfg.verify)) === 0) {
        trace("lean/direct: no decision between the candidates — the first one ships");
        await setTree(deps.exec, wt, first.branch);
      }
    }
  } finally {
    await removeCandidates(deps.exec, ctx.repoRoot, ctx.issue);
  }
  if (competing.length === 0) return fell(DIRECT_FELL_EMPTY);

  /** Fold the run's tree into one commit on `at`, with the non-test reading the cause needs. */
  async function foldAt(
    at: string,
    nonTest: number,
    recordCause?: boolean,
  ): Promise<DirectFoldOutcome> {
    return directFold({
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

  // The fold of the run's tree: the decision's result, or a candidate's content standing in for it.
  const attempt = await foldAt(
    headBefore,
    await changedSource(deps.exec, wt, headBefore, cfg.verify),
    true,
  );
  folded.cause = attempt.fellCause;
  const fold = attempt.report;

  if (fold === undefined || fold.files.length === 0)
    return fell(fold === undefined ? DIRECT_FELL_NO_HEAD : DIRECT_FELL_EMPTY);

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
  // round bought on a red nobody can name is the #2748 lesson. The round is bounded by the named constant
  // and by the build purse at entry: the candidates and the decision are not billed rounds, so the purse
  // check reads the table's counter and not the number of dispatches this step made.
  for (let round = 0; round < DIRECT_GATE_FIX_ROUNDS; round++) {
    // The cut is read once, here, so a wall refusal has one site: `directGateFixSkip` is handed the answer
    // rather than reading the flag itself, and `gateRoom` is the only other reader of the same two fields.
    const cut = verify.wallCut === true || gateWasCut(verify.reason);
    const skip = directGateFixSkip(verify, cut);
    if (skip !== undefined) {
      if (verify.verdict === "red") trace(`lean/direct: no fix round — the head's gate ${skip}`);
      break;
    }
    if (deps.buildAttempts >= deps.maxBuildAttempts) {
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
      }),
      wt,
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

import path from "node:path";
import { DIRECT_VERIFY_REASON_CAP } from "./lean-direct-fields.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { normaliseDirectBuild } from "./lean-direct-fold.ts";
import { LENGTH_REBUY_NOTE, leanDirectLengthRebuyEnabled } from "./lean-direct-length-rebuy.ts";
import { directPrompt, directRegressionPrompt } from "./lean-direct-prompt.ts";
import { leanDirectRegressionRoundEnabled } from "./lean-direct-regression-round-switch.ts";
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
  };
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
  }).catch((err: unknown) => {
    trace(`lean/direct: the fold could not account for the tree (${(err as Error).message})`);
    return undefined;
  });

  if (fold === undefined || fold.files.length === 0)
    return fell(fold === undefined ? DIRECT_FELL_NO_HEAD : DIRECT_FELL_EMPTY);

  const head = await deps
    .exec("git", { argv: ["rev-parse", "HEAD"], cwd: wt, timeout: 30_000, maxBuffer: 1024 * 1024 })
    .then((r) => (r?.stdout ?? "").trim())
    .catch(() => "");
  if (!/^[0-9a-f]{40}$/.test(head) || head === headBefore) return fell(DIRECT_FELL_NO_HEAD);

  // The head's own gate, as telemetry. It never routes, and it never throws at the caller: an
  // infra throw from inside it is recorded as one named refusal, because a head that was already
  // red at the base is worth a reviewer's eyes and costs the run no builder round.
  let verify: DirectVerify;
  try {
    verify = await directVerifyOutcome(ctx, deps.verifyDeps ?? directVerifyDeps());
  } catch (err) {
    verify = {
      verdict: "unknown",
      reason: `direct verify (telemetry only): the gate could not run (${(err as Error).message})`,
    };
  }
  // A red gate names what this change broke (a red already present at the base is excused). One
  // fix round, under the same purse rule as the re-buy above, gets the gate's own words.
  let delivered = head;
  if (
    verify.verdict === "red" &&
    leanDirectRegressionRoundEnabled() &&
    rows.length - 1 < retriesAllowed
  ) {
    const fixed = await regressionRound(
      ctx,
      deps,
      wt,
      head,
      spec,
      verify,
      config.config,
      fence,
      rows,
    );
    if ("verify" in fixed) {
      delivered = fixed.head;
      verify = fixed.verify;
    } else {
      // The first head's tree, possibly on a new commit above the rejected round (see keepFirst).
      if (fixed.head !== undefined) delivered = fixed.head;
      verify = {
        ...verify,
        reason: clipReason(`regression round rejected (${fixed.rejected}); ${verify.reason}`),
      };
    }
  }
  trace(`lean/direct: delivered ${delivered.slice(0, 8)} (${verify.verdict} on its own gate)`);
  return {
    kind: "delivered",
    head: delivered,
    verify,
    ...(rows.length === 0 ? {} : { dispatches: rows }),
  };
}

/**
 * The ONE fix round a red direct gate buys. Returns the newer head and its gate ONLY when the round
 * earned it: the fold kept source, the head still differs from the run's base, and the gate is now
 * green. Every other ending puts the worktree back on the first head and returns why, so the
 * first head and its red stand, and the record names the rejected round. Those endings are: a throw, a fold that kept nothing or could
 * not account for the tree, a child that moved HEAD itself, an emptied change, or a gate still red
 * or unknown. The round is bounded by the step's re-buy purse, like the re-buy (see the caller).
 */
async function regressionRound(
  ctx: DirectCtx,
  deps: DirectStepDeps,
  wt: string,
  head: string,
  spec: import("./lean/spec.ts").PiSpec,
  first: DirectVerify,
  config: Awaited<ReturnType<DirectStepDeps["configure"]>>,
  fence: ReturnType<typeof directWriteFence>,
  rows: DispatchUsageRow[],
): Promise<{ head: string; verify: DirectVerify } | { rejected: string; head?: string }> {
  const git = (argv: string[]) =>
    deps
      .exec("git", { argv, cwd: wt, timeout: 60_000, maxBuffer: 1024 * 1024 })
      .then((r) => ({ ok: true, out: (r?.stdout ?? "").trim() }))
      .catch(() => ({ ok: false, out: "" }));
  // A round that did not earn its head is recorded, not erased. When it made a commit, the delivered
  // head becomes a commit ON TOP of it whose tree is the first head's, so the bytes delivered are the
  // first head's and the round stays in the branch history an offline grade can read. When that
  // commit cannot be made, the tree is put back on the first head as before.
  const keepFirst = async (why: string): Promise<{ rejected: string; head?: string }> => {
    const tip = (await git(["rev-parse", "HEAD"])).out;
    // Only a commit ON the first head is the round's: a child that amended, reset or detached HEAD
    // made something else, and that is put back on the first head with nothing kept.
    const made =
      /^[0-9a-f]{40}$/.test(tip) &&
      tip !== head &&
      (await git(["rev-parse", `${tip}^`])).out === head;
    const restore = made
      ? (
          await git([
            "commit-tree",
            `${head}^{tree}`,
            "-p",
            tip,
            "-m",
            `lean: regression round rejected (${why.split("\n")[0]?.slice(0, 160)}); restore the first head's tree`,
          ])
        ).out
      : "";
    const kept = /^[0-9a-f]{40}$/.test(restore) ? restore : head;
    await git(["reset", "-q", "--hard", kept]);
    await git(["clean", "-fdq"]);
    trace(
      `lean/direct: the regression round did not earn its head (${why}) — the first head's tree stands`,
    );
    return {
      rejected: made ? `${why}; round head ${tip}` : why,
      ...(kept === head ? {} : { head: kept }),
    };
  };
  try {
    const prompt = directRegressionPrompt({
      issue: ctx.issue,
      spec,
      worktree: wt,
      gateReason: first.reason,
    });
    const budget = deps.arm(config.buildRow);
    const result = await deps.dispatch(
      { role: "developer", prompt, cwd: wt },
      { writeFence: fence, ...budget.opts, extraArgs: ["--no-skills"] },
    );
    rows.push(dispatchUsageRow(result));
    const fold = await normaliseDirectBuild({
      exec: deps.exec,
      wt,
      repoRoot: ctx.repoRoot,
      branch: ctx.run.branch,
      headBefore: head,
      attempt: deps.buildAttempts + rows.length,
      issue: ctx.issue,
      verify: config.verify,
      ...(config.protectedPaths === undefined ? {} : { protected: config.protectedPaths }),
    }).catch(() => undefined);
    if (fold === undefined) return keepFirst("the fold could not account for the tree");
    if (fold.files.length === 0) return keepFirst("the round kept nothing");
    const next = (await git(["rev-parse", "HEAD"])).out;
    if (!/^[0-9a-f]{40}$/.test(next) || next === head) return keepFirst("no new head");
    const parent = (await git(["rev-parse", `${next}^`])).out;
    if (parent !== head) return keepFirst("the new head is not a commit on the first head");
    if (ctx.run.baseSha.trim() !== "") {
      const empty = await deps
        .exec("git", {
          argv: ["diff", "--quiet", ctx.run.baseSha, next, "--"],
          cwd: wt,
          timeout: 60_000,
        })
        .then(() => true)
        .catch(() => false);
      if (empty) return keepFirst("the round emptied the change");
    }
    let verify: DirectVerify;
    try {
      verify = await directVerifyOutcome(ctx, deps.verifyDeps ?? directVerifyDeps());
    } catch {
      return keepFirst("the gate could not run on the new head");
    }
    if (verify.verdict !== "green") return keepFirst(`the gate is still ${verify.verdict}`);
    return {
      head: next,
      verify: {
        ...verify,
        reason: clipReason(`regression round fixed a red gate; ${verify.reason}`),
      },
    };
  } catch (err) {
    return keepFirst(`the round threw (${(err as Error).message})`);
  }
}

/** A direct gate reason within the record's cap (`DIRECT_VERIFY_REASON_CAP`). */
function clipReason(reason: string): string {
  return reason.length <= DIRECT_VERIFY_REASON_CAP
    ? reason
    : `${reason.slice(0, DIRECT_VERIFY_REASON_CAP - 1)}…`;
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

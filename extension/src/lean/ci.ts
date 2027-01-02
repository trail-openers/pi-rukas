/**
 * lean/ci — the step that OBSERVES the pipeline: required checks plus the full tier.
 *
 * A child's prose ("CI looks fine") is not an outcome here. `green` is granted only
 * when two executed things agree about one named commit:
 *
 *   1. the forge's own required-check verdict — `gh pr view`'s `mergeStateStatus`
 *      (which already encodes the repo's required-check rules) plus `gh pr checks`'
 *      rows, both read at the PR head, and both re-read every minute while a row is
 *      still running: an unfinished check is not a failed one. A `BLOCKED` with every
 *      required check passed is no red: it waits for a person, and `land` leaves it to one;
 *   2. the project's FULL-tier verify command, run locally in the run's own worktree
 *      at the head the run's gate certified. The gate's own green of the same command at
 *      that exact head is that run; it is not run twice.
 *
 * The second half is the reason `land` may trust `ci` at all: a run must not reach
 * the merge on the fast tier plus the frozen tests alone. With no full tier
 * configured this step returns `red` naming that gap. A red full tier is excused
 * only when the base commit printed every failure line the head printed
 * (`ci-excuse.ts`), and the green records the excuse.
 *
 * A red is a verdict and the machine routes it (a repair while one is left, then handback). A
 * throw is infrastructure — an unreadable `gh`, a killed or un-startable tier, checks
 * that never finished inside the wait's bound, a worktree that is no longer the tree
 * the gate certified — which the engine turns into handed-back rather than a build
 * round.
 *
 * **The architectural bound.** Between `build`/`verify` and this handler nothing is
 * pushed, so the code the run produced exists ONLY in this worktree, and `ci`
 * necessarily executes its full tier FROM DISK — it never calls `checkout`, `switch`,
 * `reset`, `clean` or `stash`. What the green actually claims is that
 * **the disk still matches the head the record says was built**: HEAD is re-read
 * against the direct head the review certified, HEAD must still sit on the
 * run's branch, and the tree must pass lean's clean-tree gate (`assertTreeClean`).
 */
import { attemptsHead } from "../lean-direct-attempts-ready.ts";
import { landableHead } from "../lean-direct-land.ts";
import { reviewOutOfTime } from "../lean-direct-repair-room.ts";
import { isBaseConflictReason } from "./ci-base-conflict.ts";
import type { CiDeps } from "./ci-deps.ts";
import { CI_FULL_TIER, fullTierExcuse } from "./ci-excuse.ts";
import type { GlForge } from "./ci-forge-gl.ts";
import { ciTierBudgetMs } from "./ci-tier-budget.ts";
import {
  CHECKS_FAILED,
  NO_CHECKS_REASON,
  checksRedReason,
  ciConfig,
  tierFailure,
} from "./ci-tier.ts";
import { DEFAULT_BUDGETS, type WorkConfig } from "./config.ts";
import type { HandlerCtx } from "./engine.ts";
import { prNumberFromLog } from "./review-log.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import { specifyBranch, specifyWorktreePath } from "./specify-tree.ts";
import { RED_TIERS_MAX, RED_TIER_MAX_CHARS, clipNames } from "./state-outcome-gates.ts";
import type { RedRecord } from "./state-outcome-gates.ts";
import { type Outcome, newestDecided } from "./state.ts";
import { budgetFor } from "./step-budget.ts";
import { oneLine } from "./text-fence.ts";
import { toVerifyCmdInfra } from "./verify-cmd.ts";
import { clipReason } from "./verify-deps.ts";
import { assertTreeClean } from "./verify-recheck.ts";
import { VerifyInfraError } from "./verify-types.ts";

/**
 * The `ci` budget's minutes for one loaded config. One number feeds BOTH bounds of the
 * step — the forge wait and the full tier — so neither drifts from the other or from
 * `.pi/work.json`; `DEFAULT_BUDGETS` is the fallback only where the config carries no
 * `ci` row at all.
 *
 * A `0` here is the shipped default, not a bound of zero: elsewhere a budget `0` means
 * "no bound", but this number is a timeout handed to both the wait and the tier, so `0`
 * would read as "expire immediately". So `<= 0` takes the shipped number.
 */
function ciMinutes(cfg: WorkConfig): number {
  const configured = budgetFor(cfg, "ci")?.minutes ?? 0;
  return configured > 0 ? configured : (DEFAULT_BUDGETS.ci?.minutes ?? 30);
}

/**
 * Is the disk still the head this run was certified at?
 *
 * `ci` runs its full tier as a shell command IN the worktree, so the tree it judges is
 * whatever is on disk when the handler starts, and nothing is pushed between the
 * build/verify gate and here. The only way to make "the full tier ran at the verified
 * head" honest is to PROVE the disk still holds that head, with the same reads
 * `verify-recheck.ts` makes after every tier:
 *
 *   - HEAD must equal `verified` — a `git checkout` of anything else, or a commit made
 *     since the gate, is refused here rather than graded;
 *   - HEAD must still sit on the run's own branch — `--detach` leaves the same sha on
 *     no branch, and everything after this step pushes the branch;
 *   - the tree must be clean, through {@link assertTreeClean} — a rewritten or
 *     untracked file means the tier would run over bytes no commit holds.
 *
 * Every refusal throws: this is the machine having moved, not the code being wrong.
 */
async function assertDiskAtVerifiedHead(
  deps: CiDeps,
  wt: string,
  verified: string,
  branch: string,
): Promise<void> {
  const read = async (argv: string[], why: string): Promise<string> => {
    const ran = await deps
      .exec("git", {
        argv: [...NO_HOOKS, ...argv],
        cwd: wt,
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      })
      .catch(() => undefined);
    if (ran === undefined)
      throw new VerifyInfraError(`could not re-read ${why} in ${wt} before the full tier`);
    return (ran.stdout ?? "").trim();
  };
  const head = await read(["rev-parse", "HEAD"], "HEAD");
  if (head !== verified)
    throw new VerifyInfraError(
      `the worktree ${wt} is at ${head === "" ? "no readable head" : head.slice(0, 12)}, not the verified head ${verified.slice(0, 12)} — the full tier would run over a tree this run never certified`,
    );
  // `symbolic-ref -q` exits 1 with no output when HEAD is detached; any other
  // failure is a git that would not answer, and is never blamed on the run.
  const symbolic = await deps
    .exec("git", {
      argv: [...NO_HOOKS, "symbolic-ref", "--short", "-q", "HEAD"],
      cwd: wt,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    })
    .catch((err: unknown) => {
      const e = err as { code?: unknown; stderr?: unknown };
      if (e?.code === 1 && String(e.stderr ?? "").trim() === "") return { stdout: "" };
      throw new VerifyInfraError(`could not re-read the branch in ${wt} before the full tier`);
    });
  if ((symbolic.stdout ?? "").trim() !== branch)
    throw new VerifyInfraError(
      `the worktree ${wt} is not on the run's branch ${branch} — the full tier would run on a tree taken off the ref everything after this step pushes`,
    );
  await assertTreeClean(deps.exec, wt, "ci");
}

/** How much of the base excuse's refusal the red reason quotes: one line, the line it names included. */
const EXCUSE_WHY_CHARS = 400;

/**
 * What a red `ci` records about the gate that failed, beside its reason.
 *
 * The step has three reds — no full tier configured, the forge's checks, and the
 * tier itself — three different failures with three different owners, so each names
 * what it ran. The tier's name is `ci`'s own constant; it names no criteria, since the run
 * keeps no criterion→files map to read them from.
 */
function ciRed(opts: {
  reason: string;
  tiers: readonly string[];
  ciNotRun?: true;
  ciFailed?: true;
}): Outcome & { red: RedRecord } {
  return {
    kind: "red",
    reason: opts.reason,
    ...(opts.ciNotRun === true ? { ciNotRun: true } : {}),
    ...(opts.ciFailed === true ? { ciFailed: true } : {}),
    red: {
      tiers: clipNames(opts.tiers, RED_TIERS_MAX, RED_TIER_MAX_CHARS),
      criteria: [],
    },
  };
}

/**
 * A red that would buy a repair (`ciFailed`, routed by `lean/machine.ts`), asked first whether that repair
 * could finish before the run's deadline, by the same room a review's repair is asked (#3502). When it
 * could not, the red buys none: it is recorded without `ciFailed`, so the run hands back, and its reason
 * ends with the `no repair` line that says why.
 */
function repairRed(
  ctx: HandlerCtx,
  opts: { reason: string; tiers: readonly string[] },
): Outcome & { red: RedRecord } {
  const late = reviewOutOfTime(ctx);
  if (late === undefined) return ciRed({ ...opts, ciFailed: true });
  return ciRed({ ...opts, reason: clipReason(`${opts.reason}\n${late}`) });
}

/** The derived contract's regression guards, which only the full tier enforces, as the
 * clause that makes them the reason a tier is needed — or nothing when there are none. */
function guardsNeedTier(ctx: HandlerCtx): string {
  const guards = ctx.run.derivedSpec?.guards ?? [];
  if (guards.length === 0) return "";
  return ` — and this run's derived contract carries ${String(guards.length)} regression guard(s) only that tier enforces: ${guards.map((g) => `"${g.text}"`).join("; ")}`;
}

/**
 * The `ci` step. Returns `green` | `red`; THROWS on infrastructure.
 *
 * The head it observes is the run's own: the direct head `landableHead` names,
 * which `land` later compares to the PR head. A green recorded over a tree nobody ran
 * the full tier at is the shape this step exists to make unreachable, so an absent head
 * throws rather than falling back to the worktree's — and so does one that has moved
 * since (`assertDiskAtVerifiedHead`).
 */
export async function ciOutcome(ctx: HandlerCtx, deps: CiDeps): Promise<Outcome> {
  // The head the direct certificate covers, which is what CI must run against.
  const verified = landableHead(ctx.steps) ?? attemptsHead(ctx.steps);
  if (verified === undefined)
    throw new VerifyInfraError("the step log records no verified head to run CI against");
  const prNumber = prNumberFromLog(ctx.steps);
  if (prNumber === undefined)
    throw new VerifyInfraError("the step log records no PR to read CI for");
  // The tier is the step's OWN half of the green, and it is refused before the
  // forge is resolved: a project that configured no full tier has no green on
  // offer, so the operator's diagnosis is the missing tier, not the forge —
  // and the run never pays a forge detection for a verdict it cannot earn.
  const wt = specifyWorktreePath(ctx.repoRoot, ctx.issue);
  // The project config is read ONCE here and passed to everything that wants
  // it: the configured full tier, the wait bound and the tier's bound all come
  // from this one read of the run's base commit.
  const cfg = await ciConfig(deps, ctx);
  const configuredFull = cfg.verify.full?.trim() ? cfg.verify.full : undefined;
  const configured =
    configuredFull === undefined && deps.readVerifyCmd !== undefined
      ? await deps.readVerifyCmd(wt, verified).catch((err: unknown) => {
          throw toVerifyCmdInfra(err);
        })
      : undefined;
  const full = (configuredFull ?? configured ?? "").trim();
  if (full === "")
    return ciRed({
      reason: `no full verify tier is configured (.pi/work.json verify.full at the run's base, or .pi/verify-cmd at ${verified.slice(0, 12)}): a run must not land on the fast tier plus the frozen tests alone${guardsNeedTier(ctx)}`,
      // The tier this step was owed and never got is the fact a host triages the run on.
      tiers: [CI_FULL_TIER],
      ciNotRun: true,
    });

  // The forge is resolved by the SAME detection `publish` and `land` obey, so the
  // step cannot read a GitLab MR with GitHub commands. `undefined` is an answer
  // ("no forge this harness can drive") and it throws: falling through to the gh
  // argv would let a GitLab project whose detection failed be graded on reads of a
  // forge it is not on — the silent wrong-verdict this step exists to make
  // unreachable. It is resolved only once a full tier is on offer, because a
  // project that configured none has no green to lose and its diagnosis is the
  // missing tier, not the forge.
  const forge = await deps.forge(ctx.repoRoot);
  if (forge === undefined)
    throw new VerifyInfraError(
      "no forge adapter could be resolved for this repository: ci reads the PR/MR through the forge, so it refuses to fall back to gh commands",
    );
  const gitlab = forge.forge === "gitlab";
  // On the GitLab arm the step needs the seam that hands back the MR reply the
  // readiness was composed from — without it the commit the verdict is about
  // cannot be named, which is the adapter's fault and not the MR's, so it is
  // refused here rather than collapsing into "the forge gave no head".
  if (gitlab && typeof forge.lastMrRow !== "function")
    throw new VerifyInfraError(
      "this forge adapter offers no way to read back the MR reply its readiness was composed from, so ci cannot name the commit its verdict is about",
    );

  const checks = await checksRedReason(
    deps,
    ctx,
    ctx.repoRoot,
    prNumber,
    verified,
    ciMinutes(cfg),
    gitlab,
    // The gh arm never reaches the GitLab seam, and `readForge` branches on
    // `gitlab` before touching it; the cast says "this one has the seam" for the
    // arm where that is already established above.
    forge as GlForge,
  );
  // Only a failed check buys a repair: every other reason is about the PR, not about what CI found in
  // the head. The checks the run's own contract exercises are the ones a red pipeline answers for;
  // which single row refused is the forge's sentence, not a criterion.
  if (checks?.startsWith(CHECKS_FAILED) === true)
    return repairRed(ctx, { reason: checks, tiers: [CI_FULL_TIER] });
  if (checks !== undefined)
    return ciRed({
      reason: checks,
      tiers: [CI_FULL_TIER],
      ...(checks === NO_CHECKS_REASON || isBaseConflictReason(checks)
        ? { ciNotRun: true as const }
        : {}),
    });

  // The disk is read AGAIN, immediately before the tier, because the tier runs
  // from disk: see `assertDiskAtVerifiedHead` for the bound this proves (and the
  // bound it cannot). Placed after the forge reads so a PR that is not the
  // verified head stays a RED about the forge rather than becoming an
  // infrastructure fault about the worktree — the two have different owners.
  await assertDiskAtVerifiedHead(deps, wt, verified, specifyBranch(ctx.run.branch, ctx.issue));

  const gate = newestDecided(ctx.steps, "direct")?.outcome?.directVerify;
  // Only the same command stands in for it: a `covering` roster may do less (no coverage floor).
  const ran = gate?.verdict === "green" && gate.fullSatisfiedBy === "identical";
  if (ran && gate.fullSatisfied === true && gate.verifiedHead === verified)
    return {
      kind: "green",
      reason: `the checks passed, and the run's own gate had already passed the full tests at ${verified}`,
    };

  // The tier's bound is its OWN, sequential after the wait, and of the same
  // size: waiting out 18 minutes of CI must not leave the full tier a minute.
  // When the run carries a cycle deadline it is clamped to what that deadline
  // still leaves, and the tier never starts when it leaves nothing — see
  // {@link ciTierBudgetMs}.
  const timeoutMs = ciTierBudgetMs(ctx, deps.tierTimeoutMs, ciMinutes(cfg));
  const tier = await tierFailure(deps, full, wt, timeoutMs);
  if (tier === undefined)
    return {
      kind: "green",
      reason: `the checks passed and the full verify tier passed at ${verified}`,
    };
  // A red full tier stands unless the base commit already printed every failure line the head printed: the
  // excuse is judged on the tier's own output, and it is recorded so the green says what it excused. The base
  // probe runs after the head tier, so its bound is re-read from the cycle clock now, not reused from above.
  const excuse = await fullTierExcuse({
    deps,
    ctx,
    full,
    wt,
    stream: tier.stream,
    ran: tier.ran,
    timeoutMs: ciTierBudgetMs(ctx, deps.tierTimeoutMs, ciMinutes(cfg)),
  });
  // A refusal says why on the red, so a hand-back on a red the base also had reads differently from a
  // probe that never ran; the appended line is re-clipped with the rest.
  if (excuse.kind === "refused")
    return repairRed(ctx, {
      reason: clipReason(
        `${tier.reason}\nbase excuse refused: ${oneLine(excuse.why, EXCUSE_WHY_CHARS)}`,
      ),
      tiers: [CI_FULL_TIER],
    });
  const record = excuse.record;
  return {
    kind: "green",
    reason: `the checks passed at ${verified}: the full verify tier was red, and the base commit ${record.baseSha.slice(0, 12)} already printed all ${String(record.total)} of its failure line(s) (excused)`,
    preexistingFailures: { [CI_FULL_TIER]: record },
  };
}

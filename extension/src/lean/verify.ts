/**
 * lean/verify — the run's own gate: does the work pass on the tree as it now stands?
 *
 * Nothing here asks a model what it thinks — every claim the outcome makes is something this step observed.
 * That is what makes the `green` it records worth routing on: it is the run's own verdict, and `engine.ts`'s
 * land gate reads it as such.
 *
 * The order is load-bearing, not stylistic:
 *
 *   1. **ownership and a clean tree** — a dirty tree means the tiers would report a verdict about bytes no
 *      commit holds;
 *   2. **the toolchain canary** — before any tier is trusted as green, the pinned compiler is proven to still
 *      reject a known type error;
 *   3. **the project's own pre-existing tests** — the roster (`verify-roster.ts`), run at head and at
 *      `baseSha`, ranked with the tiers: a test the base showed passing and head fails is a builder-fixable
 *      `red`, and a run that produced no roster at all is a **throw**, never a green;
 *   4. **the project tiers** — `verify.fast`, then `verify.full` when set, else the repo's committed
 *      `.pi/verify-cmd`;
 *   5. **the spec's `command` criteria**, LAST: a preservation criterion is judged on the tree the project
 *      tiers left behind rather than the one they started from.
 *
 * `green` and `red` are verdicts about the work; a **throw** is infrastructure — an unreadable tree, a killed
 * tier, an un-startable runner — which the engine turns into handed-back rather than a build round. A run in
 * which no check executed and passed is a throw too: nothing observed the work, so nothing may be green.
 *
 * A red reason is clipped to {@link RED_REASON_CLIP}: `build`'s re-entry pastes it into the developer's prompt.
 *
 * A red PROJECT TIER is not taken at its first word: `verify-baseline.ts` re-runs it once at HEAD, and a tier
 * green there counts green with the flake named in the reason. A tier red twice is probed at `baseSha` in a
 * throwaway checkout, and a tier red THERE hands the run back before a build round is billed. Only a base the
 * probe SAW red earns the hand-back: `unknown` is not a colour. The frozen tests and the `command` criteria
 * keep their first-word verdicts: exempting them would delete the run's only contract check.
 *
 * Where a tier's red is about the PROJECT's tests, the ROSTER is asked before the whole-line
 * `baselineExcuse`: a failure the base roster shows PASSING is this run's regression and is `red`, whatever
 * the line comparison made of it. A tier whose report the roster cannot read — a typecheck
 * tier, a lint tier — is not the roster's to judge and keeps the line rule.
 */
import { existsSync } from "node:fs";
import { projectCommandEnv } from "../lean-project-env.ts";
import { trace } from "../trace.ts";
import { failureLines } from "../work-driver-verify-failures.ts";
import { assertSafeRef } from "../worktree-loss.ts";
import { porcelain } from "./build-git.ts";
import type { HandlerCtx } from "./engine.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import { assertSpecifyWorktreeOwned, specifyBranch, specifyWorktreePath } from "./specify-tree.ts";
import type { PreexistingTierRecord, ProjectRosterRecord } from "./state-outcome-maps.ts";
import type { Outcome } from "./state.ts";
import { baselineRedArm } from "./verify-baseline-arm.ts";
import { preexistingReason } from "./verify-baseline-excuse.ts";
import { baselineUnusableError, flakeReason, probeTierAtBase } from "./verify-baseline.ts";
import { confirmTierRedFrom } from "./verify-baseline.ts";
import { commandCriteriaOutcome } from "./verify-commands.ts";
import { type VerifyDeps, clipReason } from "./verify-deps.ts";
import {
  commandsFailedAsExecuted,
  specCriteriaFor,
  toVerifyCmdInfra,
  verifyCmdAtHead,
} from "./verify-reads.ts";
import { recheckAfterRuns } from "./verify-recheck.ts";
import { redAttribution } from "./verify-red-attribution.ts";
import { renderRosterCommand } from "./verify-roster-command.ts";
import {
  type RosterArbitration,
  arbitrateTierWithRoster,
  buildProjectRoster,
  rosterHandbackReason,
} from "./verify-roster.ts";
import { type Executed, TIER_TIMEOUT_MS, canaryFailure, runTier, tiersOf } from "./verify-steps.ts";
import { fullTierSatisfiedBy } from "./verify-suite-command.ts";
import { tierRunStream } from "./verify-tier-rerun.ts";
import { VerifyInfraError } from "./verify-types.ts";

/** The first failure among the executed checks; an unobservable one THROWS. */
function firstFailure(...ran: Executed[]): string | undefined {
  for (const one of ran) {
    if (one.kind === "infra") throw new VerifyInfraError(one.reason);
    if (one.kind === "fail") return one.reason;
  }
  return undefined;
}

/**
 * The `verify` step. Returns `green` | `red`; THROWS on infrastructure. `deps.loadConfig` and
 * `deps.readVerifyCmd` are seams: production reads both at HEAD with `git show`.
 */
export async function verifyOutcome(ctx: HandlerCtx, deps: VerifyDeps): Promise<Outcome> {
  const { repoRoot, issue } = ctx;
  const wt = specifyWorktreePath(repoRoot, issue);
  if (!existsSync(wt)) throw new VerifyInfraError(`the worktree ${wt} does not exist`);

  // HEAD, and only HEAD: everything below is a claim about that commit.
  const headRan = await deps
    .exec("git", {
      argv: [...NO_HOOKS, "rev-parse", "HEAD"],
      cwd: wt,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    })
    .catch((err: unknown) => {
      // A git that will not answer about its own HEAD is the machine, not a verdict.
      throw new VerifyInfraError(
        `could not read HEAD in ${wt}: ${(err as Error)?.message ?? String(err)}`,
      );
    });
  const head = (headRan?.stdout ?? "").trim();
  // A sha is a sha: `assertSafeRef` below refuses a ref that could be an argument, and `verifiedHead` is later
  // matched against the PR head.
  if (!/^[0-9a-f]{40}$/.test(head))
    throw new VerifyInfraError(`could not read HEAD in ${wt} (got ${head.slice(0, 40)})`);

  // 1. The tree is ours; nothing in it is uncommitted.
  const branch = specifyBranch(ctx.run.branch, issue);
  try {
    assertSafeRef(branch);
    if (ctx.run.baseSha.trim() !== "") assertSafeRef(ctx.run.baseSha);
  } catch (err) {
    throw new VerifyInfraError((err as Error).message);
  }
  try {
    await assertSpecifyWorktreeOwned(deps.exec, {
      repoRoot,
      wt,
      baseSha: ctx.run.baseSha,
      branch,
      headMustBe: head,
    });
  } catch (err) {
    throw new VerifyInfraError((err as Error).message);
  }
  const dirty = await porcelain(deps.exec, wt).catch((err: unknown) => {
    throw new VerifyInfraError(`could not check the tree is clean: ${(err as Error).message}`);
  });

  if (dirty !== "")
    throw new VerifyInfraError(
      `the worktree ${wt} is not clean — refusing to verify uncommitted bytes: ${dirty.slice(0, 500)}`,
    );

  // What the project configured. A config this step cannot read is not a verdict on the
  // work, so it throws rather than defaulting to "no tiers".
  const config = await deps.loadConfig(repoRoot, ctx.run.baseSha).catch((err: unknown) => {
    throw new VerifyInfraError(`could not load the project config: ${(err as Error).message}`);
  });
  const verifyCmd =
    deps.readVerifyCmd === undefined
      ? await verifyCmdAtHead(deps.exec, wt, head, ctx.run.baseSha)
      : await deps.readVerifyCmd(wt, head).catch((err: unknown) => {
          throw toVerifyCmdInfra(err);
        });

  // 2. The compiler must still judge, before any tier may be trusted as green.
  const tiers = tiersOf(config.verify, verifyCmd);
  const unsound = await canaryFailure(
    tiers.map(([, cmd]) => cmd),
    wt,
    deps.exec,
  );
  if (unsound !== undefined) throw new VerifyInfraError(unsound);

  // 3. The project's OWN pre-existing tests, at head and at the base, before any tier runs: their verdict
  // ranks with the frozen contract's, and a run that produced no roster must hand back rather than reach
  // a tier that could grade it green. The base side runs in its own throwaway checkout, so it pays for
  // itself once and is the only base read a GREEN depends on. Only deps that say `skipRoster` run
  // the step as the release before the roster did: none of this happens.
  let roster: ProjectRosterRecord | undefined;
  let rostered: Executed | undefined;
  // A roster red's record rides only on the step's red: the tiers below arbitrate on a green roster alone.
  let redRoster: ProjectRosterRecord | undefined;
  if (deps.skipRoster !== true) {
    const built = await buildProjectRoster({
      exec: deps.exec,
      repoRoot,
      wt,
      baseSha: ctx.run.baseSha,
      issue,
      timeoutMs: deps.timeoutMs ?? TIER_TIMEOUT_MS,
      config: config.verify,
      fullTier: config.verify.full,
    });
    if (built.status === "none") throw new VerifyInfraError(rosterHandbackReason(built.reason));
    if (built.status === "red") {
      // Builder-fixable, and it names the tests: the round that can fix it is the point.
      rostered = { kind: "fail", reason: built.reason };
      redRoster = built.record;
    } else {
      roster = built.record;
    }
  }

  // Every red carries the roster the step observed, so a red the suite caused is never published as "no roster".
  const onRed = roster ?? redRoster;
  const redRosterField = onRed === undefined ? {} : { projectRoster: onRed };

  // 4. The project's own tiers, fast before full — the first red tier ends the loop, with one re-run and one
  // base probe behind a red. These run BEFORE the command criteria on purpose: the "after" the gate certifies
  // is the tree the project tiers produced.
  // `flake` remembers an excused tier so the green it produced says so in its reason.
  const timeoutMs = deps.timeoutMs ?? TIER_TIMEOUT_MS;
  let flake: string | undefined;
  /** A tier excused over a base that already failed the very tests it names. */
  const preexisting: Record<string, PreexistingTierRecord> = {};
  const tierResults: Executed[] = [];
  /** A tier ran at head and passed, so the green has a check behind it. */
  let tierPassed = false;
  /** Why the tier loop ended on a red the caller still owes the freeze check for. */
  let armRed: string | undefined;
  /**
   * The tier the arm settled, carried out beside its reason. It is the one red result this step WITHHOLDS from
   * `tierResults`, so the attribution below cannot find it among the executed checks.
   */
  let armTier: string | undefined;
  // The roster's own suite, when the roster passed no test. Its tier's exit 0 reports the verdicts the roster
  // already read, which say nothing passed, so that exit is not a check (see the guard below).
  const passlessSuite =
    roster !== undefined && roster.passed.length === 0
      ? renderRosterCommand(config.verify, wt)
      : undefined;
  for (const [name, cmd] of tiers) {
    // The roster's head run covered this tier, failed nothing and exited 0 (`verify-roster.ts`).
    if (name === "full" && roster?.fullSatisfied === true) {
      tierResults.push({ kind: "pass" });
      continue;
    }
    const one = await runTier(name, cmd, wt, deps.exec, deps.timeoutMs);
    if (one.kind === "pass") {
      tierResults.push(one);
      // `fullTierSatisfiedBy` is asked only whether the tier's words are the roster's command: the head's failures
      // are the roster's own finding, and they are what makes this exit no evidence.
      const isPasslessSuite =
        name === "full" &&
        passlessSuite !== undefined &&
        "bin" in passlessSuite &&
        fullTierSatisfiedBy(config.verify.full, passlessSuite, { failed: [] }, wt);
      if (!isPasslessSuite) tierPassed = true;
      continue;
    }
    if (one.kind === "infra") {
      tierResults.push(one);
      break;
    }
    // One re-run at HEAD. A tier that goes green there saw nothing stable the first time, so it is a flake and
    // the gate does not bill a build round for it. The re-run's OWN stream is kept because the arm below decides
    // pre-existence from what that run printed.
    const rerun = await tierRunStream(deps.exec, cmd, wt, timeoutMs);
    if (!confirmTierRedFrom(rerun.ran)) {
      flake = flakeReason(name, cmd);
      tierPassed = true;
      trace(`lean/verify: ${flake}`);
      continue;
    }
    // Red at HEAD twice: was it red BEFORE this run? Only a base the probe OBSERVED red earns that
    // hand-back: `unknown` is not a colour, so the tier's own red below stands.
    const probe = await probeTierAtBase({
      repoRoot,
      baseSha: ctx.run.baseSha,
      issue,
      cmd,
      timeoutMs,
      exec: deps.exec,
    });
    if (probe.status === "unusable") throw baselineUnusableError(probe.reason);
    if (probe.status === "red") {
      // The narrower question — are the tier's failures the mainline's OWN, line for line — lives in
      // `verify-baseline-excuse.ts`; what stays here is the ordering this step owns.
      const arm = await baselineRedArm({
        name,
        cmd,
        rerun,
        probe,
        wt,
        repoRoot,
        baseSha: ctx.run.baseSha,
        issue,
        // The roster is asked FIRST: a name it saw passing at base is this run's regression and no
        // line match excuses it. `uninvolved` leaves the arm's own whole-line rule in charge.
        arbitrate: (): RosterArbitration =>
          arbitrateTierWithRoster({
            roster,
            // The same reader the whole-line excuse uses, so the two cannot disagree about what a
            // stream said. Lines the classifier cannot read leave the roster uninvolved.
            headFailed: failureLines(rerun.stream),
            baseFailed: probe.stream === undefined ? [] : failureLines(probe.stream),
            baseSha: ctx.run.baseSha,
            cmd,
          }),
      });
      if (arm.throwReason !== undefined) throw new VerifyInfraError(arm.throwReason);
      if (arm.red !== undefined) {
        // The arm's hand-back is a RED the caller still owes the freeze check for, so it is carried out of the
        // loop rather than returned here.
        armRed = arm.red;
        armTier = name;
        break;
      }
      if (arm.preexisting !== undefined) {
        preexisting[name] = arm.preexisting;
        continue;
      }
      tierResults.push(one);
      break;
    }
    tierResults.push(one);
    break;
  }

  // 5. The spec's `command` criteria — preservation checks the frozen tests do not make. The only file that can
  // evidence one is a file the run's base commit already held, byte for byte: `commandCriteriaOutcome` reads the
  // entry at both `baseSha` and HEAD with `git ls-tree` and hashes the WORKING file against the base blob — an
  // index trick like `--assume-unchanged` keeps the porcelain quiet about a rewritten file.
  //
  // A spec the gate cannot read is infrastructure and THROWS; only a body that parsed and holds
  // no `command` criterion is "none".
  const specCriteria = await specCriteriaFor(deps, repoRoot, issue, ctx.run);
  const commands = await commandCriteriaOutcome(
    specCriteria,
    config.verify.test,
    wt,
    ctx.run.baseSha,
    deps.exec,
    deps.timeoutMs,
    projectCommandEnv(),
  );

  const failed = firstFailure(
    ...(rostered === undefined ? [] : [rostered]),
    ...tierResults,
    commandsFailedAsExecuted(commands),
  );
  // The arm's decision outranks the first failure: it is the reason this loop stopped on.
  const red = armRed ?? failed;
  if (red !== undefined) {
    const attribution = redAttribution({
      tiers: tierResults,
      armTier,
      // The `command` renderer's OWN composed string: an id is attributed from the line this step wrote.
      commandsReason: commands.failed,
    });
    return {
      kind: "red",
      reason: clipReason(red),
      ...(attribution === undefined ? {} : { red: attribution }),
      ...redRosterField,
    };
  }

  // The tiers run as shell commands IN the worktree, and the command tier runs test CODE, so between the checks
  // above and this point a tier may have left bytes uncommitted, committed and moved the head, or taken the
  // tree off its branch. Every licence that licensed this run is read again.
  const recheck = await recheckAfterRuns({
    exec: deps.exec,
    wt,
    head,
    branch,
    baseSha: ctx.run.baseSha,
    commands,
    who: "a verify tier",
  });
  if (recheck.kind === "red")
    return { kind: "red", reason: clipReason(recheck.reason), ...redRosterField };

  // Re-read every licence a SECOND time, after the command criteria. The pass above certified the tree clean
  // while the criteria had not run, so on its own it cannot license a green over a preservation run that
  // touched the tree. This pass names the criteria, because they are the only thing that has touched the
  // tree since.
  const afterCommands = await recheckAfterRuns({
    exec: deps.exec,
    wt,
    head,
    branch,
    baseSha: ctx.run.baseSha,
    commands,
    who: "a command criterion",
    when: "the command criteria",
  });
  if (afterCommands.kind === "red")
    return { kind: "red", reason: clipReason(afterCommands.reason), ...redRosterField };

  // A green needs a check that ran and passed: a tier that passed (a real pass or a flake's green re-run, the
  // roster's own suite excepted above), a roster test that passed, or a command criterion that executed. Anything
  // else is silence, and silence is not a pass: the run is handed back, not billed a build round.
  const executed = Object.entries(commands.executed);
  const passedCheck = tierPassed || (roster?.passed.length ?? 0) > 0;
  if (!passedCheck && executed.length === 0)
    throw new VerifyInfraError(
      `no check ran or passed at ${head}: no project tier, roster test or command criterion executed and passed — nothing judged the work`,
    );

  // A command the gate declined to run is not a verdict, but the reason still carries it on a green, and a
  // detected tier is landing authority, so its own words and its manifest are named there.
  const note =
    (tiers.length === 0 ? " (no project verify command — no tier ran)" : "") +
    (config.detection === undefined ? "" : ` — ${config.detection}`);
  // `publish` prints this reason in the PR body's Verification section, so anything the gate let go rides here
  // as a disclosure rather than reading as a clean gate. The satisfied tier rides FIRST, where no clip can cut
  // it away from the green it explains.
  const notRunnable = Object.entries(commands.notRunnable);
  const satisfiedNote =
    roster?.fullSatisfied === true
      ? "verify.full was not run again — the roster's head run covered it; "
      : "";
  // A tier excused over the base commit rides in the reason the same way a flake does, and in its own recorded
  // field besides: the record is what `publish` renders the disclosure from and what `ci` re-reads instead of
  // probing the base again.
  const excuseNote =
    Object.keys(preexisting).length === 0
      ? ""
      : ` — ${preexistingReason(Object.keys(preexisting))}`;
  return {
    kind: "green",
    reason: `${satisfiedNote}project tiers passed at ${head}${note}${flake === undefined ? "" : ` — ${flake}`}${excuseNote}`,
    verifiedHead: head,
    ...(roster === undefined ? {} : { projectRoster: roster }),
    ...(Object.keys(preexisting).length === 0 ? {} : { preexistingFailures: preexisting }),
    ...(executed.length === 0
      ? {}
      : {
          commandCriteria: Object.fromEntries(
            executed.map(([id]) => [id, COMMAND_CRITERION_PASSED]),
          ),
        }),
    ...(notRunnable.length === 0 ? {} : { commandNotRunnable: Object.fromEntries(notRunnable) }),
  };
}

/** The one word a recorded `command` criterion carries — `state-outcome` checks it. */
const COMMAND_CRITERION_PASSED = "passed";

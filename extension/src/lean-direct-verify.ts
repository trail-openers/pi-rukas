import { existsSync } from "node:fs";
import {
  directBaselineExcuse,
  directRosterBaseline,
  tierOutputStream,
} from "./lean-direct-baseline.ts";
import { commandLeg } from "./lean-direct-command.ts";
/**
 * lean-direct-verify — the DIRECT head's own gate, recorded as TELEMETRY and never as a gate.
 *
 * The direct attempt is delivered before any oracle exists, so the checks lean normally uses to
 * DECIDE cannot decide here: `verifyOutcome` refuses a run whose log holds no frozen tests, and a
 * red of its own routes a build round. Over a delivered direct head neither is wanted — a red that
 * was already red at the base must not discard the head and must not bill a builder. So this module
 * runs the same evidence the ordinary gate runs, over an EMPTY frozen contract:
 *
 *   1. the tree is the run's, at a real commit, and clean;
 *   2. the toolchain canary, before any tier may be trusted as green;
 *   3. the project's own pre-existing tests — the roster and its base arm;
 *   4. the project tiers, fast then full, with one HEAD re-run and one base probe behind a red; `full`
 *      is not run when the roster's head run exited 0, failed nothing and either was the same command
 *      or ran the tier's own runner over the whole tree. The second is a DIFFERENT command: a `full`
 *      over one directory could be red alone (a coverage floor, test order) where the whole tree is
 *      green. The record and the reason say which of the two applied;
 *   5. the spec's `command` criteria, last, on the tree the tiers left.
 *
 * There is no frozen leg and no frozen-integrity leg: with no frozen map both are vacuous, and the
 * ordinary step's refusal is replaced by this module's answer. A base probe that cannot be
 * provisioned throws `VerifyInfraError`, so the caller hands back instead of disclosing an unknown
 * verdict. Caller-command and other unjudged probe refusals stay unknown; every other refusal the hardened gates produce — a roster that could not be built or read,
 * a roster that came back red, an unobserved base, a tier that could not start or overflowed its
 * bound, an unreadable command leg, a roster in which no test passed at head — is recorded with its
 * named reason and the verdict becomes `unknown`. A verdict of `unknown` is disclosure, never a build round, never a handback, never a reason to drop the head: the machine routes to `review` whatever this says.
 */
import {
  type DirectTierRed,
  type DirectVerifyMeasures,
  NEWLY_FAILING_MAX,
} from "./lean-direct-fields.ts";
import {
  DIRECT_BASE_SKIP_REASON,
  directBaseLegsSkipped,
  gateClock,
} from "./lean-direct-gate-wall.ts";
import { type Leg, refused } from "./lean-direct-leg.ts";
import { directLegReason, directReason, directVerdictOf } from "./lean-direct-reason.ts";
import { legLedger, resetGateTree } from "./lean-direct-tree.ts";
import { ROSTER_NO_PASS, passedNothing } from "./lean-roster-no-pass.ts";
import { UNPREPARED_GATE, detectedNote } from "./lean-unprepared.ts";
import { assertSafeRef } from "./lean/../worktree-loss.ts";
import { porcelain } from "./lean/build-git.ts";
import { detectSuite } from "./lean/config-detect.ts";
import {
  assertSpecifyWorktreeOwned,
  specifyBranch,
  specifyWorktreePath,
} from "./lean/specify-tree.ts";
import type { PreexistingTierRecord, ProjectRosterRecord } from "./lean/state-outcome-maps.ts";
import { rosterNewlyFailing } from "./lean/state-outcome-maps.ts";
import { tierTimeoutMs } from "./lean/tier-minutes.ts";
import { confirmTierRedFrom, probeTierAtBase, tierExitCode } from "./lean/verify-baseline.ts";
import { toVerifyCmdInfra } from "./lean/verify-cmd.ts";
import type { VerifyDeps } from "./lean/verify-deps.ts";
import { commandsFailedAsExecuted, specCriteriaFor } from "./lean/verify-reads.ts";
import { buildProjectRoster } from "./lean/verify-roster.ts";
import { canaryFailure, runTier, tiersOf } from "./lean/verify-steps.ts";
import { isRosterCommand } from "./lean/verify-suite-command.ts";
import { tierRunStream } from "./lean/verify-tier-rerun.ts";
import { VerifyInfraError } from "./lean/verify-types.ts";
import { trace } from "./trace.ts";

/** What the direct head's gate observed. Every field is disclosure: none of it routes. */
export interface DirectVerify extends DirectVerifyMeasures {
  /** `green` when every leg that ran passed; `red` when a leg judged the work and failed it;
   *  `unknown` when the only answer on offer was a refusal to grade. */
  verdict: "green" | "red" | "unknown";
  /** The full commit the legs ran at, when the tree could be read at all. */
  verifiedHead?: string;
  /** Why the verdict is what it is, in the legs' own words. Always said: an uncoloured head still
   *  owes the reader the leg that declined to grade it. */
  reason: string;
  /** The project-test roster, when one was built — the same record shape the ordinary step writes. */
  projectRoster?: ProjectRosterRecord;
  /** The `command` criteria the leg EXECUTED and that exited 0, by id. */
  commandCriteria?: Record<string, string>;
  /** Why each `command` criterion did not run, by id. */
  commandNotRunnable?: Record<string, string>;
  /**
   * The roster's own `newlyFailing` set — the head failures its base run showed PASSING — capped at
   * {@link NEWLY_FAILING_MAX}, with `truncated` set when the cap cut it. The roster is the one oracle
   * for "this run broke these" (see `buildProjectRoster`), so this is the set the direct step's one fix
   * round is briefed with and no reader re-derives it from the roster's counts. Absent for every red
   * that is not the run's own: a tier-only red, an unexplained red, a no-pass roster, or a base list at
   * the record's cap, which is the one roster that cannot tell a new failure from an old one.
   */
  newlyFailing?: string[];
  /** {@link NEWLY_FAILING_MAX} cut {@link newlyFailing}. */
  newlyFailingTruncated?: boolean;
  /** Legs whose red was excused because every head failure also appeared at the base. */
  preexistingFailures?: Record<string, PreexistingTierRecord>;
  /**
   * The FIRST project tier the gate judged red at this head and green at the run's base — the run's own
   * tier break, with the tail that says what it died of. A tier runs no per-test report, so the roster
   * can name nothing for it, and this is what the one fix round leads its brief with. Absent for a red
   * no tier decided, and for a tier that was red at the base too.
   */
  tierRed?: DirectTierRed;
}

/** What the gate needs to know about the run: its branch, its base commit, and its contract source. */
export interface DirectRun {
  branch: string;
  baseSha: string;
  /** The host's cycle deadline, or `undefined` when the run has none: every gate leg is clamped to
   *  it. Required, so a caller cannot drop the clamp by leaving it out. */
  deadlineMs: number | undefined;
  /** The derived contract, when the run has one — read by the spec accessor the criteria come from. */
  derivedSpec?: import("./lean/state-derived-spec.ts").DerivedSpec;
  /** The run is unprepared (`lean-unprepared.ts`): the gate's one leg is the roster, by a detected command. */
  notConfigured?: boolean;
}

/** The slice of the run the gate reads: where the repo is, and which commit the run owns. */
export interface DirectVerifyCtx {
  repoRoot: string;
  issue: number;
  run: DirectRun;
  /** The run's clock; the deadline is read against it. */
  now: () => number;
  /** Room the gate leaves before the deadline on top of the handoff allowance: `directGateReserveMs`
   *  in `direct`, 0 for a gate already inside review (the adoption's). */
  reserveMs: number;
}

/**
 * Run the direct head's gate. Returns telemetry; NEVER routes, and throws only when git cannot read an
 * unprepared run's base — the caller records the answer beside the `direct` step and the run goes to
 * `review` whatever it says.
 *
 * `deps` is `VerifyDeps`'s shape, so a case that drives the ordinary step drives this one through
 * the same seams; the production wiring is `directVerifyDeps()`.
 */
export async function directVerifyOutcome(
  ctx: DirectVerifyCtx,
  deps: VerifyDeps,
): Promise<DirectVerify> {
  const { repoRoot, issue } = ctx;
  const wt = specifyWorktreePath(repoRoot, issue);
  const refusal = (reason: string, head?: string): DirectVerify => ({
    verdict: "unknown",
    reason: directReason(`direct verify (telemetry only): ${reason}`),
    ...(head === undefined ? {} : { verifiedHead: head }),
  });

  if (!existsSync(wt)) return refusal(`the worktree ${wt} does not exist`);
  const head = await deps
    .exec("git", { argv: ["rev-parse", "HEAD"], cwd: wt, timeout: 30_000, maxBuffer: 1024 * 1024 })
    .then((r) => (r?.stdout ?? "").trim())
    .catch(() => "");
  if (!/^[0-9a-f]{40}$/.test(head)) return refusal(`could not read HEAD in ${wt}`);

  const branch = specifyBranch(ctx.run.branch, issue);
  try {
    assertSafeRef(branch);
    if (ctx.run.baseSha.trim() !== "") assertSafeRef(ctx.run.baseSha);
    await assertSpecifyWorktreeOwned(deps.exec, {
      repoRoot,
      wt,
      baseSha: ctx.run.baseSha,
      branch,
      headMustBe: head,
    });
  } catch (err) {
    return refusal((err as Error).message, head);
  }
  const dirty = await porcelain(deps.exec, wt).catch(
    (err: unknown) => `could not check the tree is clean: ${(err as Error).message}`,
  );
  // A dirty tree is bytes no commit holds: the gate judged nothing, and that is a refusal, not a
  // verdict on the work.
  if (dirty !== "") return refusal(`the worktree ${wt} is not clean: ${dirty.slice(0, 500)}`, head);

  // The config of an unprepared run is not read: what it says by now is not what the run was admitted on.
  const found =
    ctx.run.notConfigured === true
      ? await detectSuite(deps.exec, repoRoot, ctx.run.baseSha)
      : undefined;
  if (found !== undefined && found.verify === undefined)
    return refusal(`${UNPREPARED_GATE}: ${found.reason}`, head);
  const config = found ?? (await deps.loadConfig(repoRoot, ctx.run.baseSha).catch(() => undefined));
  if (config === undefined)
    return refusal("could not load the project config at the run's base", head);

  const timeoutMs = deps.timeoutMs ?? tierTimeoutMs(config.verify);
  // The gate's clock (`lean-direct-gate-wall.ts`): the host deadline and any operator wall. Every
  // leg's timeout is what is left of it, and a leg that would start past it records a refusal naming it.
  const clock = gateClock(ctx.run.deadlineMs, ctx.now, ctx.reserveMs);
  const left = clock.left;
  const skipBase = (): boolean => directBaseLegsSkipped(clock.deadlineLeft(), ctx.reserveMs);
  const bounded = (): number => Math.max(1, Math.min(timeoutMs, left()));
  // The leg figures ride the run's clock — the same seam the wall's deadline is read on — so the
  // record says WHICH legs ran rather than how fast the host let them run.
  const ledger = legLedger(ctx.now);
  const { mark, rosterLeg } = ledger;
  const wallLeg = (name: string, also?: string): Leg => {
    ledger.cut = true;
    const why = clock.why();
    return refused(name, also === undefined ? why : `${why}; ${also}`);
  };
  const answer = async (verdict: DirectVerify): Promise<DirectVerify> => {
    mark();
    const result: DirectVerify = {
      ...verdict,
      legSeconds: ledger.legSeconds,
      ...(roster === undefined
        ? {}
        : {
            fullSatisfied: fullSatisfiedBy !== undefined,
            baseSkipped: roster.baseSkipped === true,
          }),
      ...(fullSatisfiedBy === undefined ? {} : { fullSatisfiedBy }),
      ...(ledger.cut ? { wallCut: true as const } : {}),
    };
    // The tree was clean when the gate started, so whatever is on it now the legs left: a killed one,
    // and a green one too. `publish` refuses a dirty tree, so it is removed before the answer.
    await resetGateTree(deps.exec, wt, head);
    return result;
  };
  const configuredFull = config.verify.full?.trim() ? config.verify.full : undefined;
  const verifyCmd =
    found === undefined && configuredFull === undefined && deps.readVerifyCmd !== undefined
      ? await deps.readVerifyCmd(wt, head).catch((err: unknown) => {
          throw toVerifyCmdInfra(err);
        })
      : undefined;
  const fullTier = configuredFull ?? verifyCmd;
  const tiers = tiersOf({ ...config.verify, full: fullTier }, undefined);
  const unsound = await canaryFailure(
    tiers.map(([, cmd]) => cmd),
    wt,
    deps.exec,
  ).catch((err: unknown) => (err as Error)?.message ?? String(err));
  // A compiler that no longer judges is a refusal to grade: the head stands, disclosed.
  if (unsound !== undefined) return refusal(`toolchain canary: ${unsound}`, head);

  const legs: Leg[] = [];
  const preexistingFailures = Object.create(null) as Record<string, PreexistingTierRecord>;
  // The FIRST tier the base excuses — the round's brief leads with its tail, and a later tier never
  // displaces the one that broke first.
  let tierRed: DirectVerify["tierRed"];

  // The project's OWN pre-existing tests, with the base arm. The hardened gate's `none` is a
  // refusal, and its `red` is a judgement about the work: both are recorded here, neither throws,
  // and neither can cost the head.
  let roster: ProjectRosterRecord | undefined;
  // The roster's own answer to "which failures are this run's", captured on every arm that computes it
  // — a roster red included — because the round's brief is judged on the roster, not on this leg's colour.
  let own: string[] | undefined;
  let unstable = "";
  let fullSatisfiedBy: DirectVerifyMeasures["fullSatisfiedBy"];
  if (left() <= 0) legs.push(wallLeg("project roster"));
  else {
    mark("roster");
    const built = await buildProjectRoster({
      exec: deps.exec,
      repoRoot,
      wt,
      baseSha: ctx.run.baseSha,
      issue,
      // The roster may run two suites (head, then base), each under this timeout.
      timeoutMs: Math.max(1, Math.min(timeoutMs, Math.floor(left() / 2))),
      config: config.verify,
      fullTier,
      unconfirmed: found !== undefined,
      legSeconds: rosterLeg,
      now: ctx.now,
      remainingMs: left,
      baseLegsSkipped: skipBase,
      baseSkipReason: DIRECT_BASE_SKIP_REASON,
    }).catch((err: unknown) => ({
      status: "none" as const,
      reason: (err as Error)?.message ?? String(err),
    }));
    const rosterBaseline = directRosterBaseline(built, config.verify.roster ?? config.verify.test);
    const rosterDisclosure = rosterBaseline.reason;
    const rosterLegDisclosure =
      rosterBaseline.problem === undefined && rosterDisclosure !== ""
        ? rosterDisclosure
        : undefined;
    if (rosterBaseline.record !== undefined) preexistingFailures.roster = rosterBaseline.record;
    if (built.status === "roster") {
      roster = built.record;
      if (built.unstable !== undefined)
        unstable = `failed once and passed when the same head was run again: ${built.unstable}; `;
      own = rosterNewlyFailing(roster);
      // Every head test failed and the base excused each one: no test judged the head. An
      // undisclosable shared id refuses the excuse instead of becoming an undisclosed green.
      legs.push(
        rosterBaseline.problem !== undefined
          ? { name: "project roster", kind: "judged", reason: rosterDisclosure }
          : passedNothing(roster.passed)
            ? refused("project roster", ROSTER_NO_PASS, rosterLegDisclosure)
            : {
                name: "project roster",
                kind: "pass",
                ...(rosterLegDisclosure === undefined ? {} : { reason: rosterLegDisclosure }),
              },
      );
      // A roster that passed nothing covers nothing, whatever its exit, so `full` is still judged.
      if (passedNothing(roster.passed)) fullSatisfiedBy = undefined;
    } else if (built.status === "red") {
      if (built.record !== undefined) {
        roster = built.record;
        if (built.record.baseSkipped === true) own = undefined;
        else
          own = rosterNewlyFailing(built.record)?.filter((name) => !built.absent?.includes(name));
      }
      // A cap-skipped head with no passing witness keeps the existing no-pass refusal.
      if (built.record?.baseSkipped === true && passedNothing(built.record.passed))
        legs.push(refused("project roster", ROSTER_NO_PASS, rosterLegDisclosure));
      else
        legs.push({
          name: "project roster",
          kind: "judged",
          reason: `${built.reason}${rosterBaseline.problem !== undefined && rosterDisclosure !== "" ? `\n${rosterDisclosure}` : ""}`,
          ...(rosterLegDisclosure === undefined ? {} : { disclosure: rosterLegDisclosure }),
        });
    } else if (left() <= 0) legs.push(wallLeg("project roster", built.reason));
    else legs.push(refused("project roster", built.reason));
  }

  const rosterRed = legs.flatMap((l) => (l.kind === "judged" ? [l.reason] : []))[0];
  for (const [name, cmd] of tiers) {
    // Only a green roster run answers for `full`. Failures equal to the base's do not: the
    // roster covers the whole tree and `full` may name one directory of it, so the two can differ.
    if (name === "full" && roster?.fullSatisfied === true) {
      fullSatisfiedBy = isRosterCommand(cmd, config.verify, wt) ? "identical" : "covering";
      continue;
    }
    // A red roster already is this command's red, and its words are what the fix round is briefed with:
    // running it at both commits again would say it twice.
    if (name === "full" && rosterRed !== undefined && isRosterCommand(cmd, config.verify, wt)) {
      tierRed ??= { name, reason: rosterRed };
      continue;
    }
    if (left() <= 0) {
      legs.push(wallLeg(`verify.${name}`));
      continue;
    }
    mark(name);
    const one = await runTier(name, cmd, wt, deps.exec, bounded()).catch((err: unknown) => ({
      kind: "infra" as const,
      reason: (err as Error)?.message ?? String(err),
    }));
    if (one.kind !== "pass" && left() <= 0) {
      legs.push(wallLeg(`verify.${name}`));
      continue;
    }
    if (one.kind === "pass") continue;
    // A kill, an overflow or a command that never started is the harness, not the work.
    if (one.kind === "infra") {
      legs.push(refused(`verify.${name}`, one.reason));
      continue;
    }
    const rerun = await tierRunStream(deps.exec, cmd, wt, bounded()).catch(() => undefined);
    // A red whose confirmation the wall cut is still a red the first run saw: said, not dropped.
    if (left() <= 0) {
      legs.push(wallLeg(`verify.${name}`, `the first run was red: ${one.reason}`));
      continue;
    }
    if (rerun === undefined || !confirmTierRedFrom(rerun.ran)) {
      trace(`lean/direct: verify.${name} did not repeat at HEAD — treated as a flake`);
      continue;
    }
    // A red seen twice at head remains a red even when the wall has spent the base probe's room.
    if (left() <= 0) {
      legs.push(wallLeg(`verify.${name}`, `red at head on two runs: ${one.reason}`));
      continue;
    }
    if (skipBase()) {
      // The head was red twice; only the base comparison is unavailable. Keep that judgement red,
      // but do not name a tierRed: without the base colour this is not a fix-round target.
      legs.push({
        name: `verify.${name}`,
        kind: "judged",
        reason: `red at head on two runs: ${one.reason}; ${DIRECT_BASE_SKIP_REASON}`,
      });
      continue;
    }
    const probe = await probeTierAtBase({
      repoRoot,
      baseSha: ctx.run.baseSha,
      issue,
      cmd,
      timeoutMs: bounded(),
      remainingMs: left,
      baseLegsSkipped: skipBase,
      baseSkipReason: DIRECT_BASE_SKIP_REASON,
      exec: deps.exec,
    }).catch((err: unknown) => {
      if (err instanceof VerifyInfraError) throw err;
      return undefined;
    });
    if (probe?.status === "unusable" && probe.infrastructure === true)
      throw new VerifyInfraError(probe.reason);
    if (left() <= 0) {
      legs.push(wallLeg(`verify.${name}`, `red at head on two runs: ${one.reason}`));
      continue;
    }
    if (probe === undefined || probe.status === "unusable" || probe.status === "unknown") {
      // No base colour excuses a head red; an unreadable probe is disclosed as unknown too.
      legs.push(
        refused(
          `verify.${name}`,
          `${one.reason}${probe === undefined ? "; the base probe could not be read" : `; base probe: ${probe.reason}`}`,
        ),
      );
      continue;
    }
    if (probe.status === "green") {
      legs.push({ name: `verify.${name}`, kind: "judged", reason: one.reason });
      tierRed ??= { name, reason: one.reason };
    } else {
      const excuse = directBaselineExcuse({
        tierName: name,
        cmd,
        baseSha: ctx.run.baseSha,
        probe,
        headExitCodes: [one.exitCode, tierExitCode(rerun.ran)],
        headStream: tierOutputStream(rerun.ran),
        headStreams: [one.stream ?? "", tierOutputStream(rerun.ran)],
        baseStream: probe.stream,
        headRoot: wt,
        repoRoot,
        issue,
      });
      if (excuse.kind === "refused") {
        legs.push({
          name: `verify.${name}`,
          kind: "judged",
          reason: `${one.reason}; base excuse refused: ${excuse.why}`,
        });
      } else {
        preexistingFailures[name] = excuse.record;
        legs.push({ name: `verify.${name}`, kind: "pass", reason: excuse.reason });
      }
    }
  }

  // The `command` tier, over the same reader the ordinary gate uses and recorded in the same two maps
  // (`lean-direct-command.ts`), so the acceptance table answers a `command` row from whichever gate
  // judged this run. It is on the gate's clock (#2760), so it cannot outlive the gate's share of the
  // room; past the wall it is not run at all, and the wall leg says so.
  if (left() > 0) mark("commands");
  const commands =
    left() <= 0
      ? undefined
      : await commandLeg({
          criteria:
            found !== undefined
              ? []
              : await specCriteriaFor(deps, repoRoot, issue, ctx.run).catch(() => undefined),
          template: config.verify.test,
          wt,
          baseSha: ctx.run.baseSha,
          exec: deps.exec,
          left,
          bounded,
        });
  if (commands === undefined || (commands.refused !== undefined && left() <= 0))
    legs.push(wallLeg("command criteria"));
  else if (commands.refused !== undefined) legs.push(refused("command criteria", commands.refused));
  else {
    const failed = commandsFailedAsExecuted(commands.outcome);
    if (failed.kind === "fail")
      legs.push({ name: "command criteria", kind: "judged", reason: String(failed.reason) });
    else if (failed.kind === "infra") legs.push(refused("command criteria", String(failed.reason)));
  }

  const verdict = directVerdictOf(legs);
  const note = found === undefined ? "" : detectedNote(found.from, verdict, roster);
  const hasPreexisting = Object.keys(preexistingFailures).length > 0;
  return answer({
    verdict,
    verifiedHead: head,
    reason: directReason(
      directLegReason(legs, head, unstable, fullSatisfiedBy) + (note === "" ? "" : `\n${note}`),
      hasPreexisting,
    ),
    ...(roster === undefined ? {} : { projectRoster: roster }),
    ...(hasPreexisting ? { preexistingFailures } : {}),
    ...(own === undefined || own.length === 0
      ? {}
      : {
          // The record's builder owns the cap: it slices to {@link NEWLY_FAILING_MAX} and says so when it
          // cut, so every reader — the brief, the record, the certificate — sees one list and one marker.
          newlyFailing: own.slice(0, NEWLY_FAILING_MAX),
          ...(own.length > NEWLY_FAILING_MAX ? { newlyFailingTruncated: true } : {}),
        }),
    ...(tierRed === undefined ? {} : { tierRed }),
    ...(commands === undefined || Object.keys(commands.executed).length === 0
      ? {}
      : { commandCriteria: { ...commands.executed } }),
    ...(commands === undefined || Object.keys(commands.notRunnable).length === 0
      ? {}
      : { commandNotRunnable: { ...commands.notRunnable } }),
  });
}

export { directVerifyDeps } from "./direct-verify-deps.ts";

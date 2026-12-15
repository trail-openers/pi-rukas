import { existsSync } from "node:fs";
import { execp } from "./exec.ts";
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
 * ordinary step's refusal is replaced by this module's answer. Nothing here turns a judgement into
 * a throw. Every refusal the hardened gates produce — a roster that could not be built or read, a
 * roster that came back red, a base probe it calls unusable, a tier that could not start or
 * overflowed its bound, an unreadable command leg, a roster in which no test passed at head — is
 * recorded with its named reason and the verdict becomes `unknown`. A verdict of `unknown` is disclosure, never a build round, never a
 * handback, never a reason to drop the head: the machine routes to `review` whatever this says.
 */
import {
  DIRECT_VERIFY_REASON_CAP,
  type DirectTierRed,
  type DirectVerifyMeasures,
  NEWLY_FAILING_MAX,
} from "./lean-direct-fields.ts";
import { gateClock } from "./lean-direct-gate-wall.ts";
import { ROSTER_NO_PASS, passedNothing } from "./lean-roster-no-pass.ts";
import { UNPREPARED_GATE } from "./lean-unprepared.ts";
import { assertSafeRef } from "./lean/../worktree-loss.ts";
import { porcelain } from "./lean/build-git.ts";
import { loadWorkConfig } from "./lean/config.ts";
import { fetchIssueBody } from "./lean/io.ts";
import {
  assertSpecifyWorktreeOwned,
  specifyBranch,
  specifyWorktreePath,
} from "./lean/specify-tree.ts";
import type { ProjectRosterRecord } from "./lean/state-outcome-maps.ts";
import { rosterNewlyFailing } from "./lean/state-outcome-maps.ts";
import { confirmTierRedFrom, probeTierAtBase } from "./lean/verify-baseline.ts";
import type { VerifyDeps } from "./lean/verify-deps.ts";
import { commandsFailedAsExecuted, specCriteriaFor } from "./lean/verify-reads.ts";
import { renderRosterCommand } from "./lean/verify-roster-command.ts";
import { buildProjectRoster } from "./lean/verify-roster.ts";
import { TIER_TIMEOUT_MS, canaryFailure, runTier, tiersOf } from "./lean/verify-steps.ts";
import { rosterCommandIsTier } from "./lean/verify-suite-command.ts";
import { tierRunStream } from "./lean/verify-tier-rerun.ts";
import type { VerifyTiers } from "./lean/verify-types.ts";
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
  /** A tier was red at the head on two runs but its base probe was cut or unusable, so the verdict is
   *  `unknown`: the proof-fix loop must not read that as a head no worse than an ungraded one. */
  redAtHead?: true;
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
  /** The run is unprepared (`lean-unprepared.ts`): there is nothing to run, and the gate grades nothing. */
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
   *  in `direct`, 0 for a proof-fix round's gate (already inside review). */
  reserveMs: number;
}

/** One leg's answer: `undefined` passed, `judged` failed the work, `refused` declined to grade. */
type Leg = { name: string } & (
  | { kind: "pass" }
  | { kind: "judged"; reason: string }
  | { kind: "refused"; reason: string }
);

/** Why a leg declined to grade, in its own words. */
function refused(name: string, reason: string): Leg {
  return { name, kind: "refused", reason };
}

/**
 * The direct gate's reason, bounded to the cap its OWN record reader enforces. The gate joins the
 * legs' raw tier and roster output, which runs to thousands of characters, and the loader of the
 * record this lands in refuses a reason over {@link DIRECT_VERIFY_REASON_CAP}: clipped here, at that
 * cap, no answer the gate gives can become the record that ends the run after its PR was opened.
 * The TAIL is the larger half, as everywhere a reason is clipped: a runner prints what it died of
 * last.
 */
function directReason(reason: string): string {
  if (reason.length <= DIRECT_VERIFY_REASON_CAP) return reason;
  const tail = Math.min(DIRECT_REASON_TAIL, DIRECT_VERIFY_REASON_CAP - 1);
  const head = DIRECT_VERIFY_REASON_CAP - tail - 1;
  return `${reason.slice(0, head)}…${reason.slice(reason.length - tail)}`;
}

/** How much TAIL one leg's words may hold inside the record's cap. */
const DIRECT_REASON_TAIL = 800;

/**
 * The least room the gate's clock must still hold before the red suite-tier skip may take the
 * tier's run away (see {@link rosterRedStandsForFull}): twice this is the floor under the tier's base
 * probe and the legs after it, so the skip never buys the very `unknown` the issue is about. A
 * tier leg is a shell command the clock bounds; this is the reserve a skip demands of it.
 */
const MIN_TIER_ROOM_MS = 60_000;

/**
 * Does a RED roster head run stand for the project's `full` tier (#3032)? The run's exit was
 * non-zero — the colour the tier's own exit would only repeat — and the tier's words spell the
 * command the roster ran ({@link rosterCommandIsTier}): the roster's head run IS the tier's head
 * run, the same program with the same operands and the same report the gate read. Unlike the green
 * stand-in, the red one takes only this verbatim arm, never the predicate's word-equivalence arms:
 * a red verdict belongs to one command's run, and a `full` with words of its own is another run —
 * a tier over one directory can be red where the whole tree is green. The report stays silent in
 * the rule on purpose: a run that exited 1 having named no failure (a coverage floor) is the red
 * whose only evidence IS its exit, and the tier's own run would repeat that exit and no more. The
 * clock is the last condition — the skip stands only while it still holds {@link MIN_TIER_ROOM_MS}
 * twice over, room for the tier's base probe and the legs after it — because a gate the wall eats
 * answers `unknown`, the very verdict this skip exists to keep. The roster cannot see the clock, so
 * this arm is the gate's, and the proof-fix round's re-gate asks it the same way.
 */
export function rosterRedStandsForFull(
  record: ProjectRosterRecord | undefined,
  verify: VerifyTiers,
  wt: string,
  left: () => number,
): boolean {
  if (
    record === undefined ||
    record.headExit === undefined ||
    record.headExit === 0 ||
    left() < 2 * MIN_TIER_ROOM_MS
  )
    return false;
  // A roster command this gate cannot render is not one the tier's words can be.
  const ran = renderRosterCommand(verify, wt);
  return "bin" in ran && rosterCommandIsTier(verify.full, ran);
}

/**
 * Run the direct head's gate. Returns telemetry; NEVER throws and NEVER routes — the caller
 * records the answer beside the `direct` step and the run goes to `review` whatever it says.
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

  // Before the config is read: what it says by now is not what this run was admitted on.
  if (ctx.run.notConfigured === true) return refusal(UNPREPARED_GATE, head);
  const config = await deps.loadConfig(repoRoot, ctx.run.baseSha).catch(() => undefined);
  if (config === undefined)
    return refusal("could not load the project config at the run's base", head);

  const timeoutMs = deps.timeoutMs ?? TIER_TIMEOUT_MS;
  // The gate's clock (`lean-direct-gate-wall.ts`): the host deadline and any operator wall. Every
  // leg's timeout is what is left of it, and a leg that would start past it records a refusal naming it.
  const clock = gateClock(ctx.run.deadlineMs, ctx.now, ctx.reserveMs);
  const left = clock.left;
  const bounded = (): number => Math.max(1, Math.min(timeoutMs, left()));
  // A leg the wall cut was killed mid-run, so its own cleanup never ran: whatever it left in the tree
  // is removed before the gate answers, or `publish` would refuse a tree the run never wrote.
  let cut = false;
  const wallLeg = (name: string, also?: string): Leg => {
    cut = true;
    const why = clock.why();
    return refused(name, also === undefined ? why : `${why}; ${also}`);
  };
  // Seconds per leg that started: opening a leg closes the one before it. The roster's own three
  // figures (head run, base run, edited-file base re-runs) are said by the roster as each ends, so a
  // reader can tell a head-red gate's base run from one that was never paid for.
  const legSeconds: Record<string, number> = {};
  const rosterLeg = (seconds: { head?: number; base?: number; edited?: number }): void => {
    for (const [which, value] of Object.entries(seconds)) {
      if (value === undefined) continue;
      // The combined `roster` figure stays what it was — the whole leg, as every reader before the
      // split wrote it — and the three figures beside it say which part of it cost what.
      legSeconds[`roster${which[0]?.toUpperCase() ?? ""}${which.slice(1)}`] = value;
    }
  };
  let open: { name: string; at: number } | undefined;
  const mark = (name?: string): void => {
    if (open !== undefined)
      legSeconds[open.name] = Math.max(0, Math.round((Date.now() - open.at) / 10) / 100);
    open = name === undefined ? undefined : { name, at: Date.now() };
  };
  const answer = async (verdict: DirectVerify): Promise<DirectVerify> => {
    mark();
    const result: DirectVerify = {
      ...verdict,
      legSeconds,
      ...(roster === undefined
        ? {}
        : {
            // The record's claim is the gate's own answer — the green arm `buildProjectRoster`
            // settled, or this module's red arm (#3032) — not the roster's field read back.
            fullSatisfied: fullSatisfiedBy !== undefined,
            baseSkipped: roster.baseSkipped === true,
          }),
      ...(fullSatisfiedBy === undefined ? {} : { fullSatisfiedBy }),
      ...(cut ? { wallCut: true as const } : {}),
    };
    if (!cut) return result;
    await deps
      .exec("git", { argv: ["reset", "-q", "--hard", head], cwd: wt, timeout: 60_000 })
      .catch(() => undefined);
    await deps
      .exec("git", { argv: ["clean", "-fdq"], cwd: wt, timeout: 60_000 })
      .catch(() => undefined);
    return result;
  };
  const tiers = tiersOf(config.verify, undefined);
  const unsound = await canaryFailure(
    tiers.map(([, cmd]) => cmd),
    wt,
    deps.exec,
  ).catch((err: unknown) => (err as Error)?.message ?? String(err));
  // A compiler that no longer judges is a refusal to grade: the head stands, disclosed.
  if (unsound !== undefined) return refusal(`toolchain canary: ${unsound}`, head);

  const legs: Leg[] = [];
  let redAtHead = false;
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
      fullTier: config.verify.full,
      legSeconds: rosterLeg,
    }).catch((err: unknown) => ({
      status: "none" as const,
      reason: (err as Error)?.message ?? String(err),
    }));
    if (built.status === "roster") {
      roster = built.record;
      own = ownFailing(roster);
      // Every head test failed and the base excused each one: no test judged the head.
      const noPass = passedNothing(roster.passed);
      legs.push(
        noPass
          ? refused("project roster", ROSTER_NO_PASS)
          : { name: "project roster", kind: "pass" },
      );
      // A roster that passed nothing covers nothing, whatever its exit: `fullSatisfiedBy` is the gate
      // saying the roster's own head run stood in for the `full` tier, and a run with no passing test
      // cannot be that stand-in. Without this the tier is skipped as covered and never judged.
      if (noPass) fullSatisfiedBy = undefined;
      // Which arm, if any, the tier loop below honours: the GREEN arm is the roster's own record
      // (its head run accepted, exited 0 and named nothing, with the tier's words the run's); the
      // RED arm is this gate's ({@link rosterRedStandsForFull}) — a run the roster could only
      // record red, whose exit and report the tier would only re-observe, skipped while the clock
      // still holds the room the legs after the roster need (#3032). The loop says WHICH words the
      // skipped tier typed; these two arms only say the run stands for it.
      else if (
        roster.fullSatisfied === true ||
        rosterRedStandsForFull(roster, config.verify, wt, left)
      )
        fullSatisfiedBy = "covering";
    } else if (built.status === "red") {
      if (built.record !== undefined) {
        roster = built.record;
        own = ownFailing(built.record);
      }
      legs.push({ name: "project roster", kind: "judged", reason: built.reason });
    } else if (left() <= 0) legs.push(wallLeg("project roster", built.reason));
    else legs.push(refused("project roster", built.reason));
  }

  // THE SUITE-TIER SKIP (#3032). When the roster's head run IS the `full` tier's run — its words,
  // with the step's report pair taken back — the gate does not pay the whole suite a second time to
  // re-observe what the roster's report already read. The roster carries the green arm (its head run
  // exited 0 and named no failure); this is the RED arm, answered here rather than in the roster
  // because it depends on the gate's own clock — and it is {@link rosterRedStandsForFull}, which
  // the proof-fix round's re-gate asks the same way. A red whose report is quiet is not this: only
  // the run's exit answers for a tier that exits non-zero having named nothing (`runTier` calls the
  // tier red on its exit), and the roster's accepted-but-quiet red carries no exit to read — it runs.
  for (const [name, cmd] of tiers) {
    // The roster's head run answered for `full`: the green arm the roster recorded, or the red arm
    // this gate settled above; the arm was taken at the roster, so the tier never re-decides it.
    // The value names the skipped tier's words: `identical` is the same words, `covering` a
    // different command over the whole tree.
    if (name === "full" && roster !== undefined && fullSatisfiedBy !== undefined) {
      fullSatisfiedBy = sameCommand(cmd, renderRosterCommand(config.verify, wt))
        ? "identical"
        : "covering";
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
    const probe = await probeTierAtBase({
      repoRoot,
      baseSha: ctx.run.baseSha,
      issue,
      cmd,
      timeoutMs: bounded(),
      exec: deps.exec,
    }).catch(() => undefined);
    if (left() <= 0) {
      redAtHead = true;
      legs.push(wallLeg(`verify.${name}`, `red at head on two runs: ${one.reason}`));
      continue;
    }
    if (probe === undefined || probe.status === "unusable") {
      redAtHead = true;
      // The hardened baseline gate's own refusal to call a tier pre-existing: recorded, never
      // thrown, so a red the mainline authored cannot be mistaken for the run's and cannot bill a
      // round that could not fix it.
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
    }
    // Red at the base too: the mainline authored it. Disclosed by the reason, excused as a verdict.
    else legs.push({ name: `verify.${name}`, kind: "pass" });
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
          criteria: await specCriteriaFor(deps, repoRoot, issue, ctx.run).catch(() => undefined),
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

  return answer({
    verdict: verdictOf(legs),
    verifiedHead: head,
    reason: directReason(reasonOf(legs, head, fullSatisfiedBy)),
    ...(roster === undefined ? {} : { projectRoster: roster }),
    ...(own === undefined || own.length === 0
      ? {}
      : {
          // The record's builder owns the cap: it slices to {@link NEWLY_FAILING_MAX} and says so when it
          // cut, so every reader — the brief, the record, the certificate — sees one list and one marker.
          newlyFailing: own.slice(0, NEWLY_FAILING_MAX),
          ...(own.length > NEWLY_FAILING_MAX ? { newlyFailingTruncated: true } : {}),
        }),
    ...(redAtHead ? { redAtHead: true as const } : {}),
    ...(tierRed === undefined ? {} : { tierRed }),
    ...(commands === undefined || Object.keys(commands.executed).length === 0
      ? {}
      : { commandCriteria: { ...commands.executed } }),
    ...(commands === undefined || Object.keys(commands.notRunnable).length === 0
      ? {}
      : { commandNotRunnable: { ...commands.notRunnable } }),
  });
}

/** The roster's own newly-failing names, as the record may carry them. `undefined` is the roster
 *  saying it cannot make the comparison (`rosterNewlyFailing`); a capped base list would otherwise
 *  read a pre-existing failure as this run's, and no round is worth buying on that. The caller owns the
 *  cap and its marker — this only answers which names are the run's. */
function ownFailing(roster: ProjectRosterRecord): string[] | undefined {
  return rosterNewlyFailing(roster);
}

/** A judgement outranks a refusal, and any answer outranks silence. */
function verdictOf(legs: Leg[]): DirectVerify["verdict"] {
  if (legs.some((l) => l.kind === "judged")) return "red";
  return legs.some((l) => l.kind === "refused") ? "unknown" : "green";
}

/** Are the tier's words exactly the argv the roster ran? */
function sameCommand(tier: string, ran: ReturnType<typeof renderRosterCommand>): boolean {
  return "bin" in ran && tier.trim().split(/\s+/).join(" ") === [ran.bin, ...ran.args].join(" ");
}

/** What the reason says, first so no clip cuts it, when `verify.full` was not run. */
const FULL_SKIPPED = {
  identical: "verify.full was not run: the roster's green head run was the same command; ",
  covering:
    "verify.full was not run: the roster's green head run, a different command over the whole tree, covered its tests; ",
};

/** The legs' own words, each named by the leg that spoke, after the skip of `full` if there was one. */
function reasonOf(legs: Leg[], head: string, skipped?: keyof typeof FULL_SKIPPED): string {
  const note = skipped === undefined ? "" : FULL_SKIPPED[skipped];
  const said = legs
    .filter((l) => l.kind !== "pass")
    .map((l) => `${l.name}: ${l.reason}`)
    .join(" | ");
  return said === ""
    ? `direct verify (telemetry only): ${note}no frozen contract, and every leg that ran passed at ${head}`
    : `direct verify (telemetry only): ${note}${said}`;
}

/** The direct gate's dependencies in production form: the same wiring `verifyDeps()` builds. */
export function directVerifyDeps(): VerifyDeps {
  return {
    exec: (cmd, opts) => execp(cmd, opts ?? {}),
    loadConfig: (repoRoot, baseSha) => loadWorkConfig(execp, repoRoot, baseSha),
    fetchIssueBody,
  };
}

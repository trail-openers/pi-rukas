/**
 * lean-direct-repair-room — whether a proof repair can still finish before the run's deadline (#3425).
 *
 * A repair visit (`lean-direct-repair.ts`) runs one developer child, then a full run of the project's
 * gate, and its new head then needs publish and a review of its own. The gate does not get all the time
 * the deadline leaves: it runs under {@link directGateReserveMs}, which keeps the review's reserve and
 * half of what is above the review's stop line for publish and the review. So the room is measured as the
 * repair's gate will get it: the clock moved on by the repair child's time, and the gate's share read off
 * {@link gateClock} with that same reserve. A repair is worth starting only when that share holds the last
 * gate's wall time.
 *
 * Only the repair's own gate must fit. A repair whose gate goes red may get one fix round (#3463), and
 * the repair visit asks the same question of it when it is due, with the gate that just ran
 * ({@link fixRoundOutOfTime}); a repair is never refused over a fix round it may not need.
 *
 * When there is no room, whatever would have bought the repair still holds the head, and the run hands
 * back saying why. The review's rules stay those of its count: a repair skipped for time relaxes nothing.
 *
 * The gate's wall time is the sum of its recorded legs (`legSeconds`); the roster's own part figures
 * (`rosterHead`, `rosterBase`, `rosterEdited`) are already inside its `roster` figure. A gate that was cut
 * recorded less than the suite needs, and a repair's gate would be cut again, so it is out of time. No
 * deadline, or a gate that recorded no leg and was not cut, answers `undefined` for a repair start:
 * today's routing. A fix round with no such wall keeps the older room rule and says why when that room is gone.
 */
import { attemptsOf } from "./lean-direct-attempts-ready.ts";
import { isSeconds } from "./lean-direct-fields.ts";
import { directGateReserveMs, gateClock, gateWasCut } from "./lean-direct-gate-wall.ts";
import { isDirectOnlyRun } from "./lean-direct-review-switch.ts";
import { isUnprepared } from "./lean-unprepared.ts";
import { MINUTE_MS } from "./lean/deadline.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import { MAX_BUILD_ATTEMPTS } from "./lean/machine.ts";
import { type Step, newestDecided } from "./lean/state.ts";

/**
 * The repair child's time when no earlier child recorded one. A repair child gets each finding with the
 * check that failed and must fix it and run the tests; ten minutes is already a quick child of that kind,
 * so the guess errs toward no repair rather than toward a repair whose gate is cut.
 */
export const REPAIR_CHILD_FLOOR_MS = 10 * MINUTE_MS;

/** What the room reads off the last gate's record. */
export interface RepairRoomGate {
  legSeconds?: unknown;
  wallCut?: unknown;
  reason?: unknown;
}

/** The last gate's wall time in milliseconds, or `undefined` when it recorded no leg. */
export function gateWallMs(legSeconds: unknown): number | undefined {
  if (!isSeconds(legSeconds)) return undefined;
  const legs = Object.entries(legSeconds).filter(([name]) => !/^roster[A-Z]/.test(name));
  if (legs.length === 0) return undefined;
  return Math.round(legs.reduce((sum, [, s]) => sum + s, 0) * 1_000);
}

/**
 * The repair child's expected time, from the child rows of the newest `direct` step. A repair child gets
 * each finding with its check and fixes it in a tree that already holds the change, so the rows that look
 * like it are the ones that did that kind of work: after a repair, the repair child and its fix round;
 * on the first review, the finisher and the gate's fix round. The first review leaves out the build's
 * first child: it wrote the change from the bare issue and may take 60% of the children's time, so
 * reading it as a repair's time would refuse repairs that fit. The longest of the rows that count is
 * taken, so the guess errs toward no repair; with none, {@link REPAIR_CHILD_FLOOR_MS}.
 *
 * `firstReview`: the rows are the build's own, led by its first child. That row is left out only when
 * another developer row stands beside it: a lone row is the only measure there is. A row that is not a
 * developer's (the reviewers of a ticket review) never counts.
 */
export function repairChildMs(dispatches: unknown, firstReview = false): number {
  if (!Array.isArray(dispatches)) return REPAIR_CHILD_FLOOR_MS;
  const developer = dispatches.filter(
    (row): row is { role: string; ms: unknown } =>
      typeof row === "object" && row !== null && (row as { role?: unknown }).role === "developer",
  );
  const times = (firstReview && developer.length >= 2 ? developer.slice(1) : developer)
    .map((row) => row.ms)
    .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms) && ms > 0);
  return times.length === 0 ? REPAIR_CHILD_FLOOR_MS : Math.max(...times);
}

/**
 * The rows the repair child's time is read from, and whether they lead with the build's first child: no
 * review was decided before the newest `direct` step, so it was no repair, and it was no visit that
 * continued an interrupted one (`directResumed`), which goes straight to the finisher.
 */
export function repairChildRows(steps: readonly Step[]): {
  dispatches: unknown;
  firstReview: boolean;
} {
  const decided = steps.filter((s) => s.outcome !== undefined);
  const at = decided.map((s) => s.state).lastIndexOf("direct");
  const outcome = at < 0 ? undefined : decided[at]?.outcome;
  return {
    dispatches: outcome?.dispatches,
    firstReview:
      outcome?.directResumed !== true &&
      !decided.slice(0, Math.max(0, at)).some((s) => s.state === "review"),
  };
}

/** Whether the gate's record says its clock cut it. */
const wasCut = (gate: RepairRoomGate): boolean =>
  gate.wallCut === true || (typeof gate.reason === "string" && gateWasCut(gate.reason));

/** What a gate starting at `start` may spend: the share its own reserve leaves it. */
const shareAt = (deadlineMs: number, start: number): number =>
  gateClock(deadlineMs, () => start, directGateReserveMs(deadlineMs, start)).left();

/** The minutes of `ms`, rounded by `round` and never below zero, for a reason line. */
const minutes = (ms: number, round: (n: number) => number): string =>
  String(Math.max(0, round(ms / MINUTE_MS)));

/** Why a gate that starts after `who`, a child of `child` ms, would get less than `wall`, or `undefined`. */
function gateShort(ctx: HandlerCtx, wall: number, child: number, who: string): string | undefined {
  const deadlineMs = ctx.run.deadlineMs;
  if (deadlineMs === undefined) return undefined;
  const share = shareAt(deadlineMs, ctx.now() + child);
  if (share >= wall) return undefined;
  return `no ${who}: the cycle deadline leaves ${minutes(deadlineMs - ctx.now(), Math.floor)} min; after a ${who} child of about ${minutes(child, Math.ceil)} min its gate would get ${minutes(share, Math.floor)} min, under the last gate's ${minutes(wall, Math.ceil)} min`;
}

/**
 * Why a repair cannot finish before the deadline, or `undefined` when it can or nobody can tell.
 * `child` is the repair child's expected time ({@link repairChildMs}).
 */
export function repairOutOfTime(
  ctx: HandlerCtx,
  gate: RepairRoomGate | undefined,
  child: number,
): string | undefined {
  if (ctx.run.deadlineMs === undefined || gate === undefined) return undefined;
  if (wasCut(gate))
    return "no repair: the last gate was cut before it finished, so a repair's gate would be cut too";
  const wall = gateWallMs(gate.legSeconds);
  return wall === undefined ? undefined : gateShort(ctx, wall, child, "repair");
}

/**
 * Why the repair this review, or a red `ci` whose check failed at the head (#3502), would buy cannot finish
 * before the deadline, or `undefined`. Asked only of a run those routes repair (`lean/machine.ts`): a
 * direct run that is not of the `attempts` mode, is prepared, and has a repair left by count. The gate
 * read is the newest `direct` step's, the one that judged the head both steps judge.
 */
export function reviewOutOfTime(ctx: HandlerCtx): string | undefined {
  const { steps } = ctx;
  if (!isDirectOnlyRun(steps) || attemptsOf(steps) !== undefined || isUnprepared(steps))
    return undefined;
  if (ctx.run.counters.buildAttempts >= MAX_BUILD_ATTEMPTS) return undefined;
  const { dispatches, firstReview } = repairChildRows(steps);
  const gate = newestDecided([...steps], "direct")?.outcome?.directVerify;
  return repairOutOfTime(ctx, gate, repairChildMs(dispatches, firstReview));
}

/** Why a repair's red gate that was cut gets no fix round: the round's gate would be cut as well. */
export const FIX_ROUND_CUT =
  "no fix round: the repair's gate was cut before it finished, so a fix round's gate would be cut too";

/**
 * Why a repair's fix round (#3463) cannot finish before the deadline, or `undefined`. Its gate starts
 * after one more child of `child` ms and must hold the wall time of the gate that just ran. A gate that
 * recorded no leg, or legs of no time at all, gives no wall to hold and answers `undefined`: the older
 * room guard in the repair visit decides that case separately.
 */
export function fixRoundOutOfTime(
  ctx: HandlerCtx,
  legSeconds: unknown,
  child: number,
): string | undefined {
  const wall = gateWallMs(legSeconds);
  if (wall === undefined || wall <= 0) return undefined;
  return gateShort(ctx, wall, child, "fix round");
}

/**
 * The older room guard's answer for a fix round, kept separate from the wall check so a gate with no
 * recorded wall keeps its routing. Its reason is still needed when that guard suppresses the round.
 */
export function fixRoundRoomOutOfTime(ctx: HandlerCtx): string | undefined {
  const deadlineMs = ctx.run.deadlineMs;
  if (deadlineMs === undefined) return undefined;
  const now = ctx.now();
  if (deadlineMs - now - directGateReserveMs(deadlineMs, now) > 0) return undefined;
  return `no fix round: the cycle deadline leaves ${minutes(deadlineMs - now, Math.floor)} min, none of it above the time kept for publish and the review`;
}

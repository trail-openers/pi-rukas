import { gateWasCut } from "./lean-direct-gate-wall.ts";
import type { RoundCtx } from "./lean-direct-proof-fix-round.ts";
import { type DirectVerify, directVerifyOutcome } from "./lean-direct-verify.ts";
/**
 * lean-direct-proof-fix-gate — the direct gate as a proof-fix round reads it (`lean-direct-proof-fix.ts`,
 * #2751): the gate re-run at a head, and the rule that says whether its reading rejects the round.
 *
 * A gate that was already red may stay red. The round must then bring no NEW failing test, and the only
 * test ids the gate has are its project roster's (the per-test report of the project's own suite). They
 * are comparable when both readings carry an uncut list and nothing else is red: a tier judged red
 * that does not run the roster's own suite (a linter, a type check) prints no ids, so it makes them
 * unavailable. Without ids the rule is strict, the very same reason, and the rejection says so.
 *
 * The gate excuses a tier that is red at the base too by its colour. With roster ids that is enough; a
 * gate without them cannot see a new failure under such a tier, so its reading, green or not, rejects
 * the round unless the two outputs compare line for line.
 *
 * A gate that its clock or a wall cut read nothing the round can be judged by, so such a round is
 * rejected whatever the verdict before was.
 */
import { isNoPassReason } from "./lean-roster-no-pass.ts";
import { isUnprepared } from "./lean-unprepared.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import { ROSTER_NAMES_CAP } from "./lean/state-outcome-maps.ts";
import { newestDecided } from "./lean/state.ts";
import { baselineExcuse } from "./lean/verify-baseline-excuse.ts";
import { renderRosterCommand } from "./lean/verify-roster-command.ts";
import { tiersOf } from "./lean/verify-steps.ts";
import { fullTierSatisfiedBy } from "./lean/verify-suite-command.ts";

/** What a reading names: the failing tests and the `command` criteria that passed. */
export interface GateIds {
  failed: readonly string[];
  criteria: readonly string[];
}

/** The gate as the loop compares it: the verdict, the legs' words, and its ids when it has them. */
export type GateRead = Pick<
  DirectVerify,
  | "verdict"
  | "reason"
  | "redAtHead"
  | "verifiedHead"
  | "legSeconds"
  | "projectRoster"
  | "commandCriteria"
  | "commandNotRunnable"
  | "wallCut"
> & {
  ids?: GateIds;
  /** The clock or a wall refused a leg, or ended a run on its timeout. */
  cut?: boolean;
  /** Why a new failure cannot be told from an old one: a tier red at the base too, without ids. */
  unjudged?: string;
};

/**
 * Why the gate's reading of the new head rejects the round, or `undefined`. It is accepted when it is
 * green, when it is red over a head already red and (ids first) no failing test is new or, without ids
 * on both sides, the reason is the very same, and when it is `unknown` over an `unknown` with the very
 * same reason. An `unknown` over any other reading, or over none, is a worse one: it says less. Always
 * rejected: a reading that could not judge the round (`unjudged`), one that is not green and was cut
 * by the clock or a wall, and an `unknown` that saw the suite red at the head (`redAtHead`).
 */
export function gateProblem(before: GateRead | undefined, after: GateRead): string | undefined {
  const went = `${before?.verdict ?? "absent"} → ${after.verdict}`;
  if (after.unjudged !== undefined)
    return `the direct gate cannot judge the round: ${after.unjudged} (${went})`;
  if (after.verdict === "green") return undefined;
  if (before?.verdict === "green") return `the direct gate went ${went}`;
  if (after.redAtHead === true && before?.verdict !== "red")
    return `the direct gate went ${went} with the suite red at the head`;
  if (after.cut === true)
    return `the direct gate was cut by the clock or a wall, so it did not judge the round (${went})`;
  if (before === undefined || before.verdict !== after.verdict)
    return `the direct gate went ${went}`;
  // Over a no-pass gate the ids see the roster alone: any other leg's new words are a new failure.
  const noPass = before.verdict === "unknown" && isNoPassReason(before.reason);
  if (noPass && before.reason !== after.reason)
    return `the direct gate went ${went} for another reason than its roster's: ${after.reason}`;
  if (before.ids === undefined || after.ids === undefined)
    return before.reason === after.reason
      ? undefined
      : `the direct gate went ${went} for another reason; without test ids to compare, only the same reason passes`;
  const known = new Set(before.ids.failed);
  const passed = new Set(after.ids.criteria);
  const fresh = [
    ...after.ids.failed.filter((id) => !known.has(id)),
    ...before.ids.criteria.filter((id) => !passed.has(id)),
  ];
  return fresh.length === 0
    ? undefined
    : `the direct gate went ${went} with a new failure: ${fresh.slice(0, 10).join(", ")}`;
}

/** The direct gate at the run worktree's head, never a throw. */
export async function gateAt(r: RoundCtx): Promise<GateRead> {
  const notConfigured = isUnprepared(r.ctx.steps);
  // An unprepared run whose delivered head could not be compared is not asked again each round: a suite too
  // slow for the clock would cost every round its time and then reject it.
  const first = newestDecided(r.ctx.steps, "direct")?.outcome?.directVerify;
  const run = {
    branch: r.ctx.run.branch,
    baseSha: r.ctx.run.baseSha,
    deadlineMs: r.ctx.run.deadlineMs,
    notConfigured,
    ...(notConfigured && first?.verdict === "unknown" ? { notCompared: first.reason } : {}),
  };
  const derived = r.ctx.run.derivedSpec;
  const wt = specifyWorktreePath(r.ctx.repoRoot, r.ctx.issue);
  // What each shell command that failed printed, in the run's worktree and in the base probe's tree.
  const redHere = new Map<string, Red>();
  const redElsewhere = new Map<string, Red>();
  // A run ended on its timeout: the wall may have set it, and the gate's words then name no wall.
  let timedOut = false;
  const exec: RoundCtx["deps"]["exec"] = (cmd, o) =>
    r.deps.exec(cmd, o).catch((err: unknown) => {
      const e = err as { stdout?: string; stderr?: string; timedOutKill?: boolean };
      const red = { cwd: String(o?.cwd), out: `${e?.stdout ?? ""}\n${e?.stderr ?? ""}` };
      if (o?.argv === undefined) (o?.cwd === wt ? redHere : redElsewhere).set(cmd, red);
      timedOut = timedOut || e?.timedOutKill === true;
      throw err;
    });
  const read = await directVerifyOutcome(
    {
      repoRoot: r.ctx.repoRoot,
      issue: r.ctx.issue,
      run: derived === undefined ? run : { ...run, derivedSpec: derived },
      now: r.ctx.now,
      // Already inside review, and the handback is all that follows: the allowance alone.
      reserveMs: 0,
    },
    { exec, loadConfig: r.deps.loadConfig, fetchIssueBody: r.deps.fetchIssueBody },
  ).catch((err: unknown): DirectVerify => ({ verdict: "unknown", reason: (err as Error).message }));
  const suite = renderRosterCommand(r.config.verify, wt);
  const unnamed = tiersOf(r.config.verify, undefined).some(
    ([, cmd]) =>
      redHere.has(cmd) &&
      !redElsewhere.has(cmd) &&
      ("reason" in suite || !fullTierSatisfiedBy(cmd, suite, { failed: [] }, wt)),
  );
  const failed = read.projectRoster?.failed;
  const named = failed !== undefined && failed.length < ROSTER_NAMES_CAP;
  // A tier whose base run gave no colour was refused, not excused: `redAtHead` says it.
  const unjudged =
    named || read.redAtHead === true
      ? undefined
      : tiersOf(r.config.verify, undefined)
          .map(([name, cmd]) =>
            excuseProblem(name, cmd, r.ctx.run.baseSha, redHere.get(cmd), redElsewhere.get(cmd)),
          )
          .find((why) => why !== undefined);
  const base: GateRead = {
    ...read,
    ...(timedOut || gateWasCut(read.reason) ? { cut: true } : {}),
    ...(unjudged === undefined ? {} : { unjudged }),
  };
  return !named || unnamed || read.redAtHead === true
    ? base
    : { ...base, ids: { failed, criteria: Object.keys(read.commandCriteria ?? {}) } };
}

/** One failed command: where it ran and what it printed. */
type Red = { cwd: string; out: string };

/**
 * Why a tier red at the head AND at the base, which the gate excuses by colour alone, leaves a new
 * failure unseen: the hardened gate's own comparison (`baselineExcuse`) admits the head's output only
 * when the base printed every line of it. `undefined` when it does, or when the tier was not red twice.
 */
function excuseProblem(
  tierName: string,
  cmd: string,
  baseSha: string,
  here: Red | undefined,
  there: Red | undefined,
): string | undefined {
  if (here === undefined || there === undefined) return undefined;
  const excuse = baselineExcuse({
    tierName,
    cmd,
    baseSha,
    probe: { status: "red" },
    headStream: here.out,
    baseStream: there.out,
    headRoot: here.cwd,
    probeRoot: there.cwd,
  });
  if (excuse.kind === "excused") return undefined;
  const known = new Set(there.out.split("\n").map((l) => l.trim()));
  const fresh = here.out.split("\n").find((l) => !known.has(l.trim()));
  return `verify.${tierName} is red at the base too and no test ids tell its failures apart: ${fresh === undefined ? "its output names no failure that can be compared" : `the base did not print "${fresh.trim().slice(0, 80)}"`}`;
}

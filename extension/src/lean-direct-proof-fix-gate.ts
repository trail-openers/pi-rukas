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
 * A gate that its clock or a wall cut read nothing the round can be judged by, so such a round is
 * rejected whatever the verdict before was.
 */
import { gateWasCut } from "./lean-direct-gate-wall.ts";
import type { RoundCtx } from "./lean-direct-proof-fix-round.ts";
import { type DirectVerify, directVerifyOutcome } from "./lean-direct-verify.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import { ROSTER_NAMES_CAP } from "./lean/state-outcome-maps.ts";
import { renderRosterCommand } from "./lean/verify-roster-command.ts";
import { tiersOf } from "./lean/verify-steps.ts";
import { fullTierSatisfiedBy } from "./lean/verify-suite-command.ts";

/** What a reading names: the failing tests and the `command` criteria that passed. */
export interface GateIds {
  failed: readonly string[];
  criteria: readonly string[];
}

/** The gate as the loop compares it: the verdict, the legs' words, and its ids when it has them. */
export type GateRead = Pick<DirectVerify, "verdict" | "reason" | "redAtHead"> & {
  ids?: GateIds;
  /** The clock or a wall refused a leg, or ended a run on its timeout. */
  cut?: boolean;
};

/**
 * Why the gate's reading of the new head rejects the round, or `undefined`. Red rejects unless the
 * head was already red and either the reason is the very same or both readings have ids and no
 * failing test is new; a green head must stay green; an `unknown` that saw the suite red at the head
 * (`redAtHead`, its base probe cut or unusable) rejects unless the head was already red; a reading
 * that is not green and was cut by the clock or a wall always rejects; any other
 * `unknown` (or no reading before) is accepted, and the caller records it.
 */
export function gateProblem(before: GateRead | undefined, after: GateRead): string | undefined {
  const was = before?.verdict ?? "absent";
  const cut = after.cut === true && after.verdict !== "green";
  if (after.verdict === "red" && !cut) {
    if (before?.verdict !== "red") return `the direct gate went ${was} → red`;
    if (before.reason === after.reason) return undefined;
    if (before.ids === undefined || after.ids === undefined)
      return "the direct gate went red → red for another reason; without test ids to compare, only the same reason passes";
    const known = new Set(before.ids.failed);
    const passed = new Set(after.ids.criteria);
    const fresh = [
      ...after.ids.failed.filter((id) => !known.has(id)),
      ...before.ids.criteria.filter((id) => !passed.has(id)),
    ];
    return fresh.length === 0
      ? undefined
      : `the direct gate went red → red with a new failure: ${fresh.slice(0, 10).join(", ")}`;
  }
  if (before?.verdict === "green" && after.verdict !== "green")
    return `the direct gate went green → ${after.verdict}`;
  if (after.verdict === "unknown" && after.redAtHead === true && before?.verdict !== "red")
    return `the direct gate went ${was} → unknown with the suite red at the head`;
  return cut
    ? `the direct gate was cut by the clock or a wall, so it did not judge the round (${was} → ${after.verdict})`
    : undefined;
}

/** The direct gate at the run worktree's head, never a throw. */
export async function gateAt(r: RoundCtx): Promise<GateRead> {
  const run = {
    branch: r.ctx.run.branch,
    baseSha: r.ctx.run.baseSha,
    deadlineMs: r.ctx.run.deadlineMs,
  };
  const derived = r.ctx.run.derivedSpec;
  const wt = specifyWorktreePath(r.ctx.repoRoot, r.ctx.issue);
  // Which shell commands failed in the run's worktree, and which in another tree (the base probe).
  const redHere = new Set<string>();
  const redElsewhere = new Set<string>();
  // A run ended on its timeout: the wall may have set it, and the gate's words then name no wall.
  let timedOut = false;
  const exec: RoundCtx["deps"]["exec"] = (cmd, o) =>
    r.deps.exec(cmd, o).catch((err: unknown) => {
      if (o?.argv === undefined) (o?.cwd === wt ? redHere : redElsewhere).add(cmd);
      timedOut = timedOut || (err as { timedOutKill?: boolean })?.timedOutKill === true;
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
  const base = timedOut || gateWasCut(read.reason) ? { ...read, cut: true } : read;
  return failed === undefined ||
    failed.length >= ROSTER_NAMES_CAP ||
    unnamed ||
    read.redAtHead === true
    ? base
    : { ...base, ids: { failed, criteria: Object.keys(read.commandCriteria ?? {}) } };
}

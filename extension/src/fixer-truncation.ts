/**
 * lean/fixer-truncation — the cost row a continuation child is billed under, and the bound it runs
 * inside. The direct proof-review re-ask (`lean-direct-proof-review-reask.ts`) is the only caller.
 *
 * `continuationRow` normalises every child-authored value (token counts, cost, ms, stop reason)
 * through the loader's own predicates. The loader drops an unparseable row silently rather than
 * rejecting the array, so one malformed field would otherwise erase the record of a paid-for
 * continuation. Normalising at this boundary means no child-authored value can make its row
 * unrecordable.
 */

import {
  DISPATCH_EMPTY_CAUSE,
  normalizeDispatchCauseDetail,
  terminalFromExit,
} from "./dispatch-empty-cause.ts";
import { STOP_REASON_MAX, isCount, isLine, isMeasure } from "./lean/state-dispatches.ts";
import type { BudgetArms, DispatchUsageRow } from "./lean/step-budget.ts";

/**
 * The continuation's cost row, from what the resumed child REPORTED.
 *
 * Built here rather than handed in by the seam, so a wave cannot bill a continuation on numbers its
 * own case typed: `role` and `runId` come from the wave, the counts from the child. A child that
 * answered no final turn has no usage to report and costs zero, the same reading `dispatchUsageRow`
 * gives a child that never started — an unrecorded number is unknown, not a small one. `ok` follows
 * the child's own verdict: a failure outcome is not a child that finished.
 *
 * Every value the CHILD authored is normalised on the way in — each token count through the loader's
 * `isCount`, `cost` and `ms` through its `isMeasure`, and the stop reason through its `isLine` at its
 * `STOP_REASON_MAX` — so the writer refuses exactly what `state-dispatches.ts` refuses, with one
 * definition of each rule. Not belt-and-braces: the loader `continue`s past a row it cannot parse
 * rather than rejecting the array, so one unparseable field deletes the WHOLE row silently. A child
 * that reported a malformed usage figure or a blank stop reason would thereby erase the record that a
 * second child was paid for, which is the #1930 under-billing shape arriving by the other door.
 * Normalising at the row boundary means no child-authored value can make its own row unrecordable.
 */
export function continuationRow(
  outcome: {
    ok: boolean;
    ms?: number;
    usage?: DispatchUsageRow["usage"];
    stopReason?: string;
    reason?: "no-session" | "unverified-role" | "spawn-failed" | "timeout" | "no-answer";
    exit?: { exitCode?: number; signal?: string };
    stderrTail?: string;
  },
  role: string,
  runId: DispatchUsageRow["runId"],
): DispatchUsageRow {
  // `ms` is child-authored like the counts, so it is normalised by the same rule: the loader's
  // `isMeasure` narrows it here rather than `dispatchesProblem` refusing the row further down.
  const ms = outcome.ms;
  const failed = outcome.ok !== true;
  const detail = normalizeDispatchCauseDetail(outcome.stderrTail ?? outcome.reason);
  let cause: DispatchUsageRow["cause"];
  let started: boolean | undefined;
  let terminal: DispatchUsageRow["terminal"];
  let causeReason: DispatchUsageRow["causeReason"];
  if (failed && outcome.reason === "timeout") {
    cause = DISPATCH_EMPTY_CAUSE.CHILD_KILLED;
    started = true;
    terminal = { kind: "none" };
  } else if (failed && outcome.reason === "no-answer") {
    started = true;
    terminal = terminalFromExit(outcome.exit?.exitCode, outcome.exit?.signal);
    cause =
      terminal.kind === "signal"
        ? DISPATCH_EMPTY_CAUSE.CHILD_SIGNALLED
        : terminal.kind === "status" && terminal.code !== 0
          ? DISPATCH_EMPTY_CAUSE.CHILD_EXITED
          : DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT;
  } else if (failed) {
    cause = DISPATCH_EMPTY_CAUSE.SPAWN_REFUSED;
    causeReason = "spawn-refused";
    started = false;
    terminal = { kind: "none" };
  }
  return {
    role,
    ms: isMeasure(ms) ? ms : 0,
    ok: !failed,
    usage: normaliseUsage(outcome.usage),
    runId,
    ...(isStopReason(outcome.stopReason) ? { stopReason: outcome.stopReason } : {}),
    ...(cause === undefined ? {} : { cause }),
    ...(started === undefined ? {} : { started }),
    ...(terminal === undefined ? {} : { terminal }),
    ...(causeReason === undefined ? {} : { causeReason }),
    ...(detail === undefined ? {} : { causeDetail: detail }),
  };
}

/** Is this a stop reason the record may carry? The loader's OWN `isLine` at the loader's OWN bound —
 *  restating either here would be two definitions of the same rule, and this module's job is to refuse
 *  exactly what `dispatchesProblem` refuses. A non-string, an empty value, one padded with space, one
 *  holding a control character, or one past the bound is no reason at all — and an empty value on the
 *  record would read as "the child stopped" to a reader comparing against `"length"`. `value` is typed
 *  `unknown` and the guard is written out rather than delegated to `isLine`, which answers `boolean`,
 *  so the caller keeps the narrowed value instead of a cast. */
function isStopReason(value: unknown): value is string {
  return typeof value === "string" && isLine(value, STOP_REASON_MAX);
}

const USAGE_COUNTS = ["input", "output", "cacheRead", "cacheWrite", "turns"] as const;
const USAGE_TOOLS = ["toolCalls", "toolErrors"] as const;

/** The row's usage block, normalised: a count that is not a non-negative safe integer is NOT an
 *  unknown-but-small number, it is a count nobody read, and it is billed as zero. Optional tool
 *  counts are dropped rather than zeroed when malformed, so a row does not claim "made no tool
 *  calls" about a child whose report was unreadable. Each field is read through a local binding, so
 *  the predicate that proves it a number is the same expression that puts it on the row. */
function normaliseUsage(usage: DispatchUsageRow["usage"] | undefined): DispatchUsageRow["usage"] {
  const count = (key: (typeof USAGE_COUNTS)[number]): number => {
    const value = usage?.[key];
    return isCount(value) ? value : 0;
  };
  const cost = usage?.cost;
  const out: DispatchUsageRow["usage"] = {
    input: count("input"),
    output: count("output"),
    cacheRead: count("cacheRead"),
    cacheWrite: count("cacheWrite"),
    // `cost` is the one field that is not an integer count — a currency total that carries fractions,
    // bounded by the loader's `isMeasure` (finite, non-negative) rather than by `isCount`.
    cost: isMeasure(cost) ? cost : 0,
    turns: count("turns"),
  };
  const fromProvider = usage?.costFromProvider;
  if (typeof fromProvider === "boolean") out.costFromProvider = fromProvider;
  for (const key of USAGE_TOOLS) {
    const value = usage?.[key];
    if (value === undefined) continue;
    if (isCount(value)) out[key] = value;
  }
  return out;
}

/** The continuation's bound: the smaller of the fixer's own ceiling and whatever the step's armed
 *  budget still allows. `undefined` bound (no armed minutes) means the fixer's ceiling alone. */
export function continuationBoundMs(budget: BudgetArms, fixerBoundMs: number): number {
  const armed = budget.opts.childBoundMs;
  return armed === undefined ? fixerBoundMs : Math.min(fixerBoundMs, armed);
}

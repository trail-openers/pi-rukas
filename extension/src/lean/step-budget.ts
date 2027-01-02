/**
 * lean/step-budget — make a `.pi/work.json` budget real.
 *
 * A per-state ceiling becomes four levers: **minutes** → `childBoundMs`, whose kill arrives as
 * `killCause: "child-bound"`; **turns / tokens** → one `AbortController` off the progress stream;
 * **stall** → the same controller, its breach frozen here from the spawn's inactivity poll. A
 * breach is a VERDICT — the child worked and the ceiling stopped it — so the step returns
 * `{kind: "budget"}` to be routed by the table. Only a turns / tokens breach may be named from a
 * `child-bound` cause; the stall verdict is only ever what the poll's breach froze.
 * Ask {@link readDispatched} BEFORE a caller's infra throw, so a stop is never read as a failure.
 */
import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import { dispatchReportDone } from "../dispatch-report-done.ts";
import { type StepBound, deadlineTrace } from "../lean-step-bound.ts";
import type { RunningState } from "../progress.ts";
import {
  hasExplicitRequiredOutputFailure,
  isExplicitReportCut,
  looksLikeRequiredOutputCompletion,
} from "../report-completeness.ts";
import type { BudgetLimit, StallArms, StallFired, StallOpts } from "../request-stall-policy.ts";
import { inertWarning, requestStallUnarmed, stallLever } from "../request-stall-policy.ts";
import { withRequiredOutputContract } from "../required-output-contract.ts";
import type { RequiredOutputItem } from "../required-output-types.ts";
import { traceWarn } from "../trace.ts";
import type { DispatchResult, DispatchSpec, DispatchUsage } from "../types.ts";
import type { Budget, WorkConfig } from "./config.ts";
import type { LeanState } from "./state.ts";

/** Which ceiling was crossed, with what it was and what the child used. */
export interface BudgetFired {
  limit: BudgetLimit;
  value: number;
  used: number;
}

/**
 * The arms a dispatch accepts, a subset of `SpawnOptions`. `budgetTurns` is the turns ceiling in its own
 * field: `armChildBounds` reads it as the denominator of the budget-progress steer.
 */
export interface BudgetOpts {
  childBoundMs?: number;
  signal?: AbortSignal;
  onProgress?: (s: RunningState) => void;
  /** Spawn handle, forwarded by the direct dispatcher for durable child liveness. */
  onStdin?: (stdin: Writable, child: ChildProcess) => void;
  budgetTurns?: number;
  /**
   * #3043 — the tokens ceiling in its own field, the counterpart of `budgetTurns`:
   * the number the budget-progress steer paces its tokens lever against. The abort
   * itself rides `signal`; this field is only the denominator, so the steer and
   * {@link armBudget}'s abort read the SAME `tokens` row and cannot disagree about
   * what the child's last warning means.
   */
  budgetTokens?: number;
  /** The grace the bound's kill sits behind: absent means the configured `childBoundGraceMs()`, a
   *  deadline-derived arm passes what the deadline still owns. */
  childBoundGraceMs?: number;
  /** #2644: quiet this long with nothing in flight is a hung request (#951). Absent = lever not armed. */
  stall?: StallOpts;
  /** #2755: the most a child sent NOW may run before its kill under the run's deadline; absent = none. */
  deadlineKillMs?: () => number;
  /**
   * #2969: this child is a REVIEWER although its `spec.role` is a worker role — the lean direct
   * proof reviewer, dispatched as `developer` so it can write its proof checks. Set on that one
   * dispatch call and forwarded to `spawnSpecialist`, which arms the repeated-message bound for the
   * seat (`SpawnOptions.reviewerSeat`). A developer child the same step dispatches without it stays
   * outside the bound.
   */
  reviewerSeat?: true;
}

/**
 * The cost of one dispatch, as the dispatching steps record it. `usage` is the child's report;
 * `role`/`ms`/`ok` are what the step observed.
 *
 * `stopReason` is the child's OWN last-turn stop reason, so a record shows a cut child after the
 * session file is gone: a review fixer that ran out of output tokens is otherwise indistinguishable
 * in the step log from one that finished its work and chose not to edit. Recording is not behaviour —
 * it is NOT behind the truncation-reask switch, so the field is present on both arms of that knob.
 */
export interface DispatchUsageRow {
  role: string;
  ms: number;
  ok: boolean;
  usage: DispatchUsage;
  /** The disposable tree a fixer worked in, when this row IS a fixer's. */
  runId?: FixRunId;
  /** The last assistant turn's stop reason, as the child's replay recorded it. Absent when nobody
   *  recorded one — which is not the same fact as the turn having ended cleanly. */
  stopReason?: string;
  /** Reviewer gate-integrity evidence, independent of the child's verdict. */
  gateIntegrityEvents?: DispatchResult["gateIntegrityEvents"];
  /** Declared report sections absent or empty in this child's final report. */
  missingRequiredOutputs?: string[];
  requiredOutputIncomplete?: boolean;
  requiredOutputCutOff?: boolean;
  requiredOutputFailed?: boolean;
}

/**
 * A fixer row's tree identity: decimal epoch milliseconds, as DATA — a number is what `Number()` turns a
 * malformed id into `NaN` before it reaches the durable record. Validated by `isRunId`.
 */
export type FixRunId = string & { readonly __fixRunId: unique symbol };

/** `spawn-child-bound.ts` stamps this on a child the wall clock ended. */
const CHILD_BOUND_CAUSE = "child-bound";

/**
 * The proof a seam hands back INSTEAD of a `DispatchResult` when the ceiling ended the child. A
 * module-private symbol, not a boolean field: a replayed child result carrying a boolean marker would
 * become the step's verdict.
 */
const STOP: unique symbol = Symbol("lean.budgetStop");

/** What a seam hands back: a child result, or the verdict built by {@link budgetStop}. */
export type BudgetStop = { readonly [STOP]: BudgetFired };

/** The only way to make a stop. Every seam builds its stop through this. */
export function budgetStop(fired: BudgetFired): BudgetStop {
  return { [STOP]: fired };
}

/** What came back: the verdict, or the child's result. One reader for both questions. */
export function readDispatched(
  r: DispatchResult | BudgetStop,
): { stop: BudgetFired } | { result: DispatchResult } {
  if (STOP in r) return { stop: r[STOP] };
  return { result: r };
}

/** Elapsed minutes a wall-clock kill reports: at least one, never short. */
function minutesUsed(ms: number): number {
  return Math.max(1, Math.ceil(ms / 60_000));
}

/** One write to the trace sink, caught: a sink that throws must never cost a child its verdict. */
function traceOnce(msg: string): void {
  try {
    traceWarn(msg);
  } catch {
    // A sink we cannot write to cannot be written to; nothing to say about it.
  }
}

/** One budget line, the same words for all four levers. */
function traceBreach(fired: BudgetFired, phrase: string): void {
  traceOnce(
    `lean budget: ${fired.limit} ${String(fired.value)} exceeded (used ${String(fired.used)}); ${phrase}`,
  );
}

/** The arms a step hands its dispatch seam: what the child gets, and the reader. `fired` reads what a
 *  ceiling breach froze, else the minutes lever inferred from a `child-bound` kill cause — a cause the
 *  wall clock stamped, so it can name turns / tokens but never the stall, which only the poll's breach
 *  ever names. `warning` is set when a wall clock was armed that the runtime will not enforce
 *  (`PI_ENSEMBLE_DISPATCH_CAPS=0`) or the stall lever armed nothing. */
export type BudgetArms = {
  opts: BudgetOpts;
  fired: (result: DispatchResult) => BudgetFired | undefined;
  warning?: string;
};

/**
 * Arm the levers of one state's budget, or nothing when it has none.
 *
 * The `minutes` lever is `childBoundMs`, enforced by `spawn-child-bound.ts` — the kill lands AFTER its
 * grace period and the reported `ms` overshoots, so {@link minutesUsed} rounds up. `turns` / `tokens` /
 * `stall` abort through one controller, and a breach of any of them is a `budget` stop, never a cancel.
 * `derived` is what the run's deadline leaves (`lean-step-bound.ts`); absent, or a row already tighter,
 * and the minutes lever is the configured row exactly as it was. No row is NO minute bound, never zero (#2753).
 */
export function armBudget(
  b: Budget | undefined,
  stall?: StallArms,
  derived?: StepBound,
): BudgetArms {
  const minutes = b?.minutes ?? 0;
  const turns = b?.turns ?? 0;
  const tokens = b?.tokens ?? 0;
  const rowMs = minutes > 0 ? minutes * 60_000 : undefined;
  const boundMs = derived?.clamped === true ? Math.max(1_000, derived.boundMs) : rowMs;
  const traced = derived === undefined ? undefined : deadlineTrace(derived);
  // The grace travels with the bound only when the deadline set it, so the kill stays inside the
  // line plus the handoff allowance instead of a configured grace past it.
  const grace = derived?.clamped === true ? { childBoundGraceMs: derived.graceMs } : {};
  // Frozen HERE: a running child's bound must not move with a later clock read, and the lever
  // derives its own window from the arms, so arming it reads no clock and cannot shift this bound.
  const stallOpts = stallLever(stall);
  // Which ceiling ended the child, frozen at the FIRST breach either path reports.
  let hit: BudgetFired | undefined;
  let minutesTraced = false;
  const minutesBreach = (result: DispatchResult): BudgetFired => {
    const breach: BudgetFired = {
      limit: "minutes",
      // The bound that DID fire: the spawn's stamp, else the row, else the deadline's clamp.
      value: minutesUsed(result.killBudgetMs ?? rowMs ?? boundMs ?? result.ms ?? 0),
      used: minutesUsed(result.ms ?? 0),
    };
    // The one lever with no hook to trace it, so the reader says it out loud. The flag dedupes.
    if (!minutesTraced) {
      minutesTraced = true;
      traceBreach(breach, traced ?? "the child stopped at its bound");
    }
    return breach;
  };
  const fired = (result: DispatchResult): BudgetFired | undefined => {
    // A turns / tokens / stall breach the hook measured outranks anything read from the cause.
    if (hit !== undefined) return hit;
    if (result.killCause !== CHILD_BOUND_CAUSE) return undefined;
    // A child that RAN or carries a stamped bound was ended by a wall clock — this arm's or a
    // sibling's (lens, adversarial, fixer): a minutes breach, never a turns / tokens ceiling it did
    // not reach (#2753). Only a child that never ran and names no bound reads as turns / tokens.
    if (boundMs !== undefined || result.killBudgetMs !== undefined || (result.ms ?? 0) > 0)
      return minutesBreach(result);
    if (turns <= 0 && tokens <= 0) return undefined;
    return turns > 0
      ? { limit: "turns", value: turns, used: 0 }
      : { limit: "tokens", value: tokens, used: 0 };
  };
  // One line, minutes half first: the ceiling the runtime will not enforce under
  // `PI_ENSEMBLE_DISPATCH_CAPS=0`, and the stall lever that armed nothing.
  const inert = inertWarning(
    boundMs === undefined ? 0 : minutes,
    requestStallUnarmed(stall?.deadlineMs, stall?.startedAt),
  );
  if (turns <= 0 && tokens <= 0 && stallOpts === undefined) {
    return {
      opts: boundMs === undefined ? {} : { childBoundMs: boundMs, ...grace },
      fired,
      ...(inert === undefined ? {} : { warning: inert }),
    };
  }
  const controller = new AbortController();
  // The one verdict, frozen at the FIRST breach either path reports: the hook below (turns /
  // tokens, on a turn tick) or `fire` on the arm the spawn's poll asks when the stream is quiet.
  let hookFailureTraced = false;
  const fire = (b: BudgetFired): void => {
    if (hit !== undefined) return;
    hit = b;
    // The abort comes before the trace: a sink we cannot write to must not cost a live child its kill.
    controller.abort();
    traceBreach(b, "stopping the child");
  };
  // A ceiling check that throws must not cost the dispatch; one failure line per ARM.
  const traceHookFailureOnce = (err: unknown): void => {
    if (hookFailureTraced) return;
    hookFailureTraced = true;
    traceOnce(`lean budget: progress hook failed: ${(err as Error).message}`);
  };
  // `spawn.ts` calls this from its stdout handler on the same tick it parses a child line. The stall
  // is NOT decided here: only the poll asks it, since a hung request emits no line and a turn tick
  // has not yet seen the line it carries (the first message back can open a tool call).
  const onProgress = (s: RunningState): void => {
    try {
      if (hit !== undefined) return;
      if (turns > 0 && s.turns > turns) fire({ limit: "turns", value: turns, used: s.turns });
      else if (tokens > 0 && s.totalTokens > tokens)
        fire({ limit: "tokens", value: tokens, used: s.totalTokens });
    } catch (err) {
      traceHookFailureOnce(err);
    }
  };
  return {
    opts: {
      ...(boundMs === undefined ? {} : { childBoundMs: boundMs, ...grace }),
      signal: controller.signal,
      onProgress,
      // The steer's denominators, present only when the corresponding ceiling exists.
      ...(turns > 0 ? { budgetTurns: turns } : {}),
      ...(tokens > 0 ? { budgetTokens: tokens } : {}),
      ...(stallOpts === undefined
        ? {}
        : {
            stall: {
              ...stallOpts,
              fire: (b: StallFired) => fire(b as BudgetFired),
            },
          }),
    },
    fired,
    ...(inert === undefined ? {} : { warning: inert }),
  };
}

/** The state's budget for this run, or `undefined` when it has none. */
export function budgetFor(cfg: WorkConfig, state: LeanState): Budget | undefined {
  return cfg.budgets[state];
}

/**
 * The one row a dispatching step records for one child it paid for. A child that never started reports no
 * cost, which is the truth; `ok` is the step's own judgement.
 */
export function dispatchUsageRow(result: DispatchResult): DispatchUsageRow {
  const check = result.requiredOutputCheck ?? result.requiredOutputs;
  const incomplete = check !== undefined && !dispatchReportDone(result);
  const cutOff =
    check !== undefined &&
    (check.status === "truncated" ||
      isExplicitReportCut(result) ||
      result.textFromStderr === true ||
      (!looksLikeRequiredOutputCompletion(result.text ?? "") &&
        !hasExplicitRequiredOutputFailure(result.text ?? "")));
  const missing =
    check === undefined ? [] : [...new Set([...check.missing, ...check.empty, ...check.failed])];
  return {
    role: result.role,
    ms: result.ms ?? 0,
    ok:
      result.ok && result.killCause === undefined && result.errorStop === undefined && !incomplete,
    usage: result.usage ?? ZERO_DISPATCH_USAGE,
    ...(typeof result.stopReason === "string" ? { stopReason: result.stopReason } : {}),
    ...(result.gateIntegrityEvents === undefined
      ? {}
      : { gateIntegrityEvents: result.gateIntegrityEvents }),
    ...(missing.length === 0 ? {} : { missingRequiredOutputs: missing }),
    ...(check === undefined ? {} : { requiredOutputIncomplete: incomplete }),
    ...(cutOff ? { requiredOutputCutOff: true } : {}),
    ...(check !== undefined && check.failed.length > 0 ? { requiredOutputFailed: true } : {}),
  };
}

/** A child that threw before a report still owes its declaration a row. */
export function requiredOutputErrorRow(
  declaration: readonly RequiredOutputItem[],
): DispatchUsageRow {
  const missing = declaration.map((item) => (typeof item === "string" ? item : item.name));
  return dispatchUsageRow({
    role: "developer",
    ok: false,
    text: "",
    toolUses: [],
    ms: 0,
    exitCode: 1,
    requiredOutputCheck: {
      status: "truncated",
      present: [],
      missing,
      empty: [],
      failed: [],
      checks: [],
    },
  });
}

/** Build a direct child spec without changing callers that have no declaration. */
export function directDispatchSpec(
  role: string,
  prompt: string,
  cwd: string,
  requiredOutputs?: readonly RequiredOutputItem[],
): DispatchSpec {
  const spec: DispatchSpec = {
    role,
    prompt,
    cwd,
    ...(requiredOutputs === undefined ? {} : { requiredOutputs }),
  };
  return withRequiredOutputContract(spec);
}

/** Bill the first child and its one continuation separately. */
export function dispatchUsageRows(result: DispatchResult): DispatchUsageRow[] {
  const rows = [dispatchUsageRow(result)];
  const continuation = result.requiredOutputContinuation;
  if (continuation?.ran !== true) return rows;
  const exitCode = continuation.exitCode ?? (continuation.ok ? 0 : 1);
  const cut =
    continuation.stopReason !== undefined &&
    continuation.stopReason !== "stop" &&
    continuation.stopReason !== "end_turn";
  rows.push(
    dispatchUsageRow({
      ...result,
      ok:
        continuation.ok &&
        !cut &&
        exitCode === 0 &&
        continuation.killCause === undefined &&
        continuation.errorStop === undefined,
      text: result.text,
      toolUses: [],
      ms: continuation.ms ?? 0,
      exitCode,
      usage: continuation.usage,
      stopReason: continuation.stopReason,
      killCause: continuation.killCause,
      errorStop: continuation.errorStop,
      textFromStderr: undefined,
      requiredOutputCheck: result.requiredOutputCheck ?? result.requiredOutputs,
      requiredOutputs: undefined,
      requiredOutputContinuation: undefined,
    }),
  );
  return rows;
}

export function missingRequiredOutputs(rows: readonly DispatchUsageRow[]): string[] {
  return [...new Set(rows.flatMap((row) => row.missingRequiredOutputs ?? []))];
}

export function requiredOutputVerdictFields(
  rows: readonly DispatchUsageRow[],
  selected?: readonly DispatchUsageRow[],
): {
  missingRequiredOutputs?: string[];
} {
  const missing = missingRequiredOutputs(requiredOutputSelectedRows(rows, selected));
  return missing.length === 0 ? {} : { missingRequiredOutputs: missing };
}

export function requiredOutputSelectedRows(
  rows: readonly DispatchUsageRow[],
  selected?: readonly DispatchUsageRow[],
): readonly DispatchUsageRow[] {
  if (selected !== undefined) return selected;
  // A reviewer row has no declaration to recover. Select the latest row that
  // actually carried a required-output check, not merely the latest child.
  const checked = rows.filter((row) => row.requiredOutputIncomplete !== undefined);
  return (checked.length === 0 ? rows : checked).slice(-1);
}

export function requiredOutputFoldBlocked(
  rows: readonly DispatchUsageRow[],
  selected?: readonly DispatchUsageRow[],
): boolean {
  return requiredOutputSelectedRows(rows, selected).some(
    (row) => row.requiredOutputIncomplete === true,
  );
}

export function requiredOutputFailure(
  rows: readonly DispatchUsageRow[],
  selected?: readonly DispatchUsageRow[],
): string | undefined {
  const current = requiredOutputSelectedRows(rows, selected);
  if (current.some((row) => row.requiredOutputCutOff === true)) {
    const names = missingRequiredOutputs(current);
    return names.length === 0
      ? "the developer report was cut off before required outputs were delivered"
      : `the developer report was cut off before required outputs were delivered: ${names.join(", ")}`;
  }
  if (current.some((row) => row.requiredOutputFailed === true)) {
    const names = missingRequiredOutputs(current);
    return names.length === 0
      ? "required outputs were not verified"
      : `required outputs were not verified: ${names.join(", ")}`;
  }
  const missing = missingRequiredOutputs(current);
  if (missing.length > 0) return `required outputs missing or empty: ${missing.join(", ")}`;
  if (current.some((row) => row.requiredOutputIncomplete === true))
    return "required outputs were not verified";
  return undefined;
}

/** What a child that reported nothing cost: all zeroes, so the record never reads as "free". */
const ZERO_DISPATCH_USAGE: DispatchUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  turns: 0,
  toolCalls: 0,
  toolErrors: 0,
};

export const FIXER_ROLE = "developer";

/** The one budget sentence, rendered from the typed trio. Every surface prints it from here. */
export function budgetSentence(state: LeanState, fired: BudgetFired): string {
  return `${state} stopped: ${fired.limit} budget ${String(fired.value)} exceeded (used ${String(fired.used)})`;
}

/**
 * plan-angle-verdict — the /plan barrier's per-angle DELIVERY verdict (#2703).
 *
 * Split from plan-investigate.ts along the 500-line seam (AGENTS.md §12); the
 * barrier that applies it stays there and this module owns the rule, its failure
 * ladder, and the degraded literal both render sites assert.
 *
 * The defect this closes: the verdict keyed on raw tool-call presence
 * (`toolUses.length > 0`), so an angle child that made plenty of tool calls —
 * searches, reads, and `report_plan_item` calls whose arguments all failed the
 * schema — was recorded `ok: true` while delivering zero items. It then reached
 * the gap gate labelled as having run, and its empty typed sections fell back
 * silently. The test is the schema-valid ITEMS the child delivered, never whether
 * it was busy.
 *
 * Two rules the shapes depend on:
 *
 *   - **the kill signals are read before the item count**. A killed child reports
 *     `toolUses: []` because `agent_end.messages` keeps only the last retry
 *     segment, so its zero count says nothing about delivery — it would otherwise
 *     be labelled degraded, and an operator reading "degraded delivery" over a
 *     timeout would look for a reporting bug that is not there. A kill, an
 *     ended-as-done at the bound, or a provider error keeps its existing wording.
 *   - **`rawCalls === 0` is judged before the degraded arm**. Zero reporter calls
 *     is the reporter-missing diagnostic (the companion extension never loaded),
 *     and `allAnglesFailedSpec` exact-matches that literal over every failed angle
 *     to decide between the preflight text and the generic dispatched-angles text.
 *     Collapsing the two shapes into one degraded label would make an install
 *     that shipped no reporter read as "the model did not make the calls".
 */
import type { PLAN_ITEM_KINDS } from "./plan-reporter.ts";
import type { DispatchResult } from "./types.ts";

/**
 * One structured item an angle child reported through `report_plan_item`. The
 * typed sections of the drafted spec are built from these, never from prose.
 */
export interface PlanItemKind {
  kind: PlanItemKindName;
  text: string;
  angle: string;
}

export type PlanItemKindName = (typeof PLAN_ITEM_KINDS)[number];

/**
 * What one investigation angle delivered, as the barrier recorded it. The
 * delivery group (`delivered` / `extractedItems` / `cost`) is written ONCE at the
 * barrier by `angleDelivery` below and preserved verbatim by every post-barrier
 * spread: `delivered: false` is the degraded shape, `extractedItems` is the count
 * BEFORE `applyNeverClaimFilter`, and `cost` is absent when the run reported no
 * usage (unknown, not zero). The three travel together — a partial group is bytes
 * no producer emitted, and the cache guard makes it a MISS — while all three
 * absent means delivered, as it does for entries written before #2703.
 */
export interface AngleFindings {
  name: string;
  ok: boolean;
  text: string;
  /** Structured items from this angle's tool calls (empty = zero valid calls). */
  toolUses: PlanItemKind[];
  /** Why the angle is not ok (timeout/provider/prose-only/degraded) — rendered, never hidden. */
  failure?: string;
  delivered?: boolean;
  extractedItems?: number;
  cost?: number;
}

/**
 * The degraded-delivery literal: the angle child was dispatched, made tool calls,
 * and delivered zero schema-valid items. A distinct literal from the
 * reporter-missing and provider-error strings, and it must stay that way —
 * `allAnglesFailedSpec` exact-matches the reporter-missing error over every failed
 * angle, so an all-degraded run must land on the generic dispatched-angles text,
 * never the preflight text. Exported so both render sites (the Technical-context
 * not-ok branch of `draftSpec` and the failed-angle list of `renderPlanResult`)
 * can be asserted against one copy.
 */
export const PLAN_DEGRADED_DELIVERY_FAILURE =
  "degraded delivery: tool calls made, zero schema-valid report_plan_item items delivered";

/**
 * The dispatch fields the verdict reads. A `Pick`, so the verdict's whole input
 * surface is named: an angle child's kill / bound / provider signal and its exit
 * code, and nothing else.
 */
export type AngleDispatch = Pick<
  DispatchResult,
  "ok" | "exitCode" | "killCause" | "endedAsDone" | "errorStop"
>;

/** Whether the child carried a signal that ended its run before it could report. */
function killedBeforeReporting(r: AngleDispatch): boolean {
  return r.killCause !== undefined || r.endedAsDone !== undefined || r.errorStop !== undefined;
}

/**
 * The delivery verdict, ONE copy: an angle counts as delivered only when the child
 * was dispatched, carried no kill / ended-as-done / provider-error signal, and
 * yielded at least one schema-valid item.
 */
export function angleDelivered(r: AngleDispatch, extractedItems: number): boolean {
  return r.ok && !killedBeforeReporting(r) && extractedItems > 0;
}

/**
 * The failure disclosure for one angle child, a ladder over the SAME fields as the
 * verdict so the two cannot disagree: undefined when delivered, and otherwise the
 * first arm that matches. `extractedItems` is the schema-valid count and
 * `rawCalls` the schema-agnostic count of `report_plan_item` calls — the two are
 * distinct precisely so the reporter-missing case stays separable from the
 * degraded one. The last arm stays reachable: a call whose `arguments` is not an
 * object counts as a raw call and extracts to nothing.
 */
export function angleFailure(
  r: AngleDispatch,
  rawCalls: number,
  extractedItems: number,
): string | undefined {
  if (angleDelivered(r, extractedItems)) return undefined;
  if (!r.ok)
    return `dispatch failed or timed out (exit ${r.exitCode ?? "?"}${r.exitCode === 143 ? " — killed at the dispatch bound" : ""})`;
  if (r.errorStop) return "provider error mid-stream";
  if (killedBeforeReporting(r)) return "killed at a bound before delivering items";
  if (rawCalls === 0)
    return "0 report_plan_item calls — reporter may not have loaded (check pi version / --extension)";
  if (extractedItems === 0) return PLAN_DEGRADED_DELIVERY_FAILURE;
  return "returned no structured items (prose only)";
}

/**
 * The per-angle delivery group, recorded ONCE at the barrier: the extracted-item
 * count on a delivered angle, and the degraded marker (`delivered: false`, count
 * 0) only when the verdict carries the degraded literal. A child that was killed
 * or errored gets no group at all — its failure wording already says what
 * happened, and a marker beside a non-degraded failure is a shape the guard must
 * refuse. `cost` is present only when the dispatch reported usage: absent means
 * unknown (a result rebuilt from disk), not zero.
 */
export function angleDelivery(
  r: Pick<DispatchResult, "usage">,
  ok: boolean,
  failure: string | undefined,
  extractedItems: number,
): { delivered?: boolean; extractedItems?: number; cost?: number } {
  if (!ok && failure !== PLAN_DEGRADED_DELIVERY_FAILURE) return {};
  return {
    delivered: ok,
    extractedItems,
    ...(r.usage ? { cost: r.usage.cost } : {}),
  };
}

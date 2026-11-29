/**
 * plan-findings — the investigation angle's record: what one Phase-2 child
 * delivered, and how the barrier says so.
 *
 * The shape lives here rather than beside the drafter that reads it because it
 * is the BARRIER's contract (plan-investigate.ts writes every field, the cache
 * guard re-validates the bytes it read back, and the drafter only reads it), and
 * because `plan-draft.ts` sits at the AGENTS.md §12 line cap. `plan-draft.ts`
 * re-exports the type, so consumers keep naming one module.
 */
import type { PlanItemKind } from "./plan-draft.ts";

export interface AngleFindings {
  name: string;
  ok: boolean;
  text: string;
  /** Structured items from this angle's tool calls (empty = zero valid calls). */
  toolUses: PlanItemKind[];
  /** Why the angle is not ok (timeout / provider / prose-only / degraded) — rendered, never hidden. */
  failure?: string;
  /**
   * #2703 — the delivery evidence of an angle, an all-or-nothing optional
   * group: ABSENT means delivered, which is exactly the pre-#2703 shape (every
   * angle the barrier wrote before this group existed, and every hand-written
   * fixture). The barrier writes it on one shape only — the degraded angle that
   * made `report_plan_item` calls and extracted nothing schema-valid from them —
   * so the verdict can key on what was DELIVERED while the failure literal still
   * names the child's own tool.
   *
   * `extractedItems` is the PRE-filter extraction length (what the reporter
   * schema admitted), so the NEVER CLAIM post-filter and the operator-line
   * stages cannot turn an angle that delivered into the degraded shape.
   */
  delivered?: false;
  extractedItems?: number;
  /** The child's token spend, when its replay carried usage (display only). */
  cost?: number;
}

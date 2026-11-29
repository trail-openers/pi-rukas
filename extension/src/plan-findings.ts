/**
 * plan-findings — the investigation angle's record: what one Phase-2 child
 * delivered, and how the barrier says so.
 *
 * The shape lives here rather than beside the drafter that reads it because it
 * is the BARRIER's contract (plan-investigate.ts writes every field, the cache
 * guard re-validates the bytes it read back, and the drafter only reads it), and
 * because `plan-draft.ts` sits at the AGENTS.md §12 line cap. `plan-draft.ts`
 * re-exports the type, so consumers keep naming one module. The angle's failure
 * ladder lives here for the same reason: it is part of how the barrier says what
 * one child delivered, and `plan-investigate.ts` sits at the cap.
 */
import type { PlanItemKind } from "./plan-draft.ts";
import type { DispatchResult } from "./types.ts";

/**
 * The angle's failure wording, decided by the ladder below. `undefined` when
 * the angle is ok. The ladder's order is load-bearing (#2703 AC3): the transport
 * arms first, then the kill at a bound, then the reporter-missing arm (rawCalls
 * 0), then the degraded arm — a child that made calls and delivered nothing.
 *
 * The reporter-missing arm is byte-frozen: it predates #2703, and a test pins
 * its exact bytes so an edit that would fold it into the degraded wording shows
 * up RED rather than moving both sides together. Do not reword it to agree with
 * `reporterMissingError` — `allAnglesFailedSpec` compares that OTHER literal (the
 * pre-spawn stat failure, which this arm never emits) to decide between "no
 * angles were dispatched" and the dispatched-angles sentence, and test-plan-angle-delivery-reporter-missing.ts
 * asserts the barrier's own literal does NOT satisfy that comparison.
 *
 * `rawCalls` is the count of `report_plan_item` toolUses the child made whether
 * or not the item schema admitted them, so it separates "reporter missing" from
 * "child was dumb" without ever deciding the verdict itself.
 */
export function angleFailure(
  r: Pick<DispatchResult, "ok" | "exitCode" | "errorStop" | "killCause" | "endedAsDone">,
  args: { ok: boolean; rawCalls: number },
): string | undefined {
  return args.ok
    ? undefined
    : !r.ok
      ? `dispatch failed or timed out (exit ${r.exitCode ?? "?"}${r.exitCode === 143 ? " — killed at the dispatch bound" : ""})`
      : r.errorStop
        ? "provider error mid-stream"
        : // #2703 AC2 — a child killed at a bound reports `toolUses: []` because
          // `agent_end.messages` keeps only the last retry segment, so its zero
          // item count says nothing about delivery. Labelling that degraded sends
          // the operator hunting a reporting bug that is not there. Same gate the
          // duplicate-risk verdict uses in plan-investigate.ts.
          r.killCause !== undefined || r.endedAsDone !== undefined
          ? PLAN_KILLED_FAILURE
          : // The kill gate is evaluated twice — here, and in the barrier's own
            // `killedAtBound` that decides whether to write `delivered: false`
            // (plan-investigate.ts). A kill reaching the arm below would label a
            // cap pi-rukas imposed as the child's own reporting fault, and the
            // same shape would carry a delivery marker as if it had chosen not to
            // deliver. test-plan-angle-delivery-shapes.ts is the guard: its
            // `fs.every((f) => f.failure === PLAN_KILLED_FAILURE)` row and its
            // `delivered === undefined` row are one barrier run each, so they
            // fail together the moment the two gates disagree.
            args.rawCalls === 0
            ? "0 report_plan_item calls — reporter may not have loaded (check pi version / --extension)"
            : PLAN_DEGRADED_FAILURE;
}

export interface AngleFindings {
  name: string;
  ok: boolean;
  text: string;
  /** Structured items from this angle's tool calls (empty = zero valid calls). */
  toolUses: PlanItemKind[];
  /** Why the angle is not ok (timeout / kill at a bound / provider / prose-only / degraded) — rendered, never hidden. */
  failure?: string;
  /**
   * #2703 — the delivery evidence of an angle. ABSENT means delivered, which is
   * exactly the pre-#2703 shape (every angle the barrier wrote before this group
   * existed, and every hand-written fixture). The barrier writes it on one shape
   * only — the degraded angle that made `report_plan_item` calls and extracted
   * nothing schema-valid from them — so the verdict can key on what was
   * DELIVERED while the failure literal still names the child's own tool.
   *
   * It is the ONLY field the group carries. `ok: false` plus
   * `failure === PLAN_DEGRADED_FAILURE` already state the same claim, and a
   * companion extraction count and the child's cost were written for the #2704 /
   * #2705 render sites that never read them — on the one shape that wrote them
   * the count was provably always 0 — so the cache guard no longer polices bytes
   * no consumer can observe.
   */
  delivered?: false;
}

/**
 * #2703 — the failure literal for the degraded angle: the child made
 * `report_plan_item` calls and the reporter schema admitted none of them, so it
 * delivered nothing while its dispatch reported success. The verdict keys on
 * delivered items and this string is what both render sites (the Technical
 * context line and the failed-angle list) show, so it is ONE constant rather
 * than a sentence at each site.
 */
export const PLAN_DEGRADED_FAILURE =
  "degraded: made report_plan_item calls but delivered 0 schema-valid items (prose only)";

/**
 * #2703 — the failure literal for an angle killed at a dispatch bound before it
 * delivered items (a `killCause`, or the sibling shape that ended as DONE at its
 * bound). Distinct from {@link PLAN_DEGRADED_FAILURE}: a kill is a cap pi-rukas
 * imposed, not a child whose reporting was broken, and the child's zero item
 * count is an artefact of the kill rather than an observation about delivery.
 */
export const PLAN_KILLED_FAILURE =
  "killed at the dispatch bound before delivering items (zero items reflect the kill, not the reporting)";

/** Build the barrier's angle records from either a dispatch or a grace cut. */

import { reportedPlanDuration, reportedPlanModel } from "./plan-child-timing.ts";
import { extractPlanItems } from "./plan-draft.ts";
import type { PlanItemKind } from "./plan-draft.ts";
import type { AngleFindings } from "./plan-findings.ts";
import { angleFailure, killedAtDispatchBound } from "./plan-findings.ts";
import type { AngleCut } from "./plan-straggler.ts";
import type { DispatchResult } from "./types.ts";

/** The existing dispatch-to-finding ladder, kept beside the new cut shape. */
export function findingFromDispatch(name: string, r: DispatchResult): AngleFindings {
  const toolUses = r.toolUses; // #633: DispatchResult declares toolUses: unknown[] (non-optional)
  const items = extractPlanItems(toolUses, name);
  // #893 — raw count of report_plan_item toolUses (schema-valid or not),
  // distinct from the post-extraction count. Zero raw calls means the
  // child never called the reporter at all (possibly never loaded);
  // >0 with zero valid items means the calls were schema-invalid.
  const rawCalls = toolUses.filter(
    (tu) => !!tu && typeof tu === "object" && (tu as { name?: string }).name === "report_plan_item",
  ).length;
  // Structured-first (D8, fail-closed, #2703): an angle is "ok" only when
  // the dispatch succeeded AND it DELIVERED at least one schema-valid
  // item. The verdict used to key on `toolUses.length > 0` — the RAW call
  // count — so a child that fired reporter calls that all failed the
  // schema rode the dispatch's own `ok` into an ok:true finding with zero
  // items, and the one arm below that could name it never ran. Raw-call
  // presence is a diagnostic (it separates "reporter missing" from "child
  // was dumb"), never a verdict.
  const killedAtBound = killedAtDispatchBound(r);
  const ok = r.ok && !r.errorStop && !killedAtBound && items.length > 0;
  // Only a successful, uninterrupted dispatch with reporter calls but no valid
  // items is the child-reporting degraded shape. Transport and kill outcomes
  // keep their own failure and never acquire this delivery verdict.
  const degraded = r.ok && !r.errorStop && !killedAtBound && items.length === 0 && rawCalls > 0;
  // Disclosure (vipune fixture run, C3/C5): a failed angle used to
  // vanish silently from the drafted body and the result. The failure
  // reason travels on the finding so both render sites can show the
  // hole (a timed-out child exits 143 under the timeout above). The
  // ladder itself is `angleFailure` in plan-findings.ts.
  // A kill is not a delivery judgement (#2703 AC2): the child's zero item
  // count is an artefact of the kill, so the delivery group — which would
  // record `delivered: false` — is written on the degraded shape only.
  // Computed ONCE and handed to the ladder too, so the wording and the
  // marker cannot drift apart (`killedAtDispatchBound`, plan-findings.ts).
  const failure = angleFailure(r, { ok, rawCalls, killedAtBound });
  return {
    name,
    ok,
    text: r.text,
    toolUses: items,
    extractedItems: items.length,
    failure,
    ...(reportedPlanDuration(r.ms) === undefined
      ? {}
      : { durationMs: reportedPlanDuration(r.ms) as number }),
    ...(reportedPlanModel(r.model) === undefined
      ? {}
      : { model: reportedPlanModel(r.model) as string }),
    // The delivery marker is written on the degraded shape only (AC4).
    // extractedItems is recorded separately on every fresh finding, so an old
    // cache entry without either field remains a hit.
    ...(degraded
      ? {
          delivered: false as const,
          // The usage figures needed by the reviewer and operator report cross the barrier.
          ...(r.usage === undefined
            ? {}
            : {
                usage: {
                  ...(r.usage.turns === undefined ? {} : { turns: r.usage.turns }),
                  ...(r.usage.toolCalls === undefined ? {} : { toolCalls: r.usage.toolCalls }),
                  ...(r.usage.cost === undefined ? {} : { cost: r.usage.cost }),
                },
              }),
        }
      : {}),
  };
}

/** A cut is a cap imposed by the barrier, not a child delivery judgement. */
export function cutAngleFinding(name: string, cut: AngleCut): AngleFindings {
  const toolUses: PlanItemKind[] = [];
  return {
    name,
    ok: false,
    text: "",
    toolUses,
    extractedItems: 0,
    failure: angleFailure(
      { ok: false, exitCode: 137, errorStop: undefined },
      { ok: false, rawCalls: 0, killedAtBound: true, cutShort: true },
    ),
    elapsedMs: cut.elapsedMs,
    graceMs: cut.graceMs,
    extensionMs: cut.extensionMs,
  };
}

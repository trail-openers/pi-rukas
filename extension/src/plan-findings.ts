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
import { PLAN_STRAGGLER_EXTENSION_MS, PLAN_STRAGGLER_GRACE_DEFAULT_MS } from "./plan-straggler.ts";
import type { DispatchResult, DispatchUsage } from "./types.ts";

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
 *
 * `killedAtBound` is the SAME gate the barrier uses to decide whether to write
 * the delivery group, passed in rather than re-derived: the ladder's kill arm
 * and the barrier's delivery marker are one claim about one child, and two
 * copies of the predicate are two chances for the disclosure literal and the
 * marker to disagree.
 */
export function angleFailure(
  r: Pick<DispatchResult, "ok" | "exitCode" | "errorStop">,
  args: { ok: boolean; rawCalls: number; killedAtBound: boolean; cutShort?: boolean },
): string | undefined {
  if (args.cutShort) return PLAN_CUT_SHORT_FAILURE;
  return args.ok
    ? undefined
    : !r.ok
      ? `dispatch failed or timed out (exit ${r.exitCode ?? "?"}${r.exitCode === 143 ? " — killed at the dispatch bound" : ""})`
      : r.errorStop
        ? "provider error mid-stream"
        : // #2703 AC2 — a child killed at a bound reports `toolUses: []` because
          // `agent_end.messages` keeps only the last retry segment, so its zero
          // item count says nothing about delivery. Labelling that degraded sends
          // the operator hunting a reporting bug that is not there. The caller
          // passes the verdict of {@link killedAtDispatchBound}; a kill reaching
          // the arm below would label a cap pi-rukas imposed as the child's own
          // reporting fault, and the same shape would carry a delivery marker as
          // if it had chosen not to deliver.
          args.killedAtBound
          ? PLAN_KILLED_FAILURE
          : args.rawCalls === 0
            ? reporterMissingFailure
            : PLAN_DEGRADED_FAILURE;
}

/**
 * The ONE kill-at-a-bound gate (#2703 AC2): a `killCause`, or the sibling shape
 * that reached its bound and ended as DONE. Read by the barrier for two
 * decisions that must never disagree — the failure wording {@link angleFailure}
 * writes, and whether the delivery group is written at all (a kill is a cap
 * pi-rukas imposed, not a judgement about what the child delivered).
 *
 * Exported so the ladder takes the verdict as an argument instead of computing
 * it a second time: with two copies, neutralising either one could be tested
 * independently and only the barrier-side copy had a RED row behind it.
 */
export function killedAtDispatchBound(
  r: Pick<DispatchResult, "killCause" | "endedAsDone">,
): boolean {
  return r.killCause !== undefined || r.endedAsDone !== undefined;
}

/**
 * The ONE "this angle delivered structured content" question (#2703 W2), asked
 * of what the BARRIER recorded rather than of the `toolUses` array. `toolUses`
 * is what survives the NEVER CLAIM post-filter and every post-barrier stage
 * after it, so counting it would call an angle that delivered — and whose items
 * the operator then ruled out — a child that delivered nothing.
 *
 * Per shape, and the claim each one is:
 *
 *   - **degraded** (reporter calls made, all schema-refused) — the child's own
 *     reporting was broken and it contributed nothing: NOT delivered. It is the
 *     one shape the barrier gives a `delivered: false` marker.
 *   - **reporter-missing** (`rawCalls === 0`) — an INSTALL fault, not a child
 *     judgement. Also NOT delivered, and it carries no marker by design: the
 *     marker is the barrier's claim about a child's reporting, and the cache
 *     guard reads its bytes (a marker beside `ok: true` is a MISS). This shape is
 *     instead recognised by the reporter-missing failure literal — the same
 *     string the ladder writes below — so the guard sees it without any new
 *     field, and the preflight-vs-generic wording choice in
 *     `allAnglesFailedSpec` (which matches the OTHER literal,
 *     `reporterMissingError`) is left exactly where it was.
 *   - **dispatch/provider failure** — NOT delivered, even when a partial reply
 *     retained structured items: the transport verdict, not the item array,
 *     decides the aggregate guard's contributing angle.
 *   - **killed at a bound** — its `toolUses: []` is an artefact of the kill
 *     (`agent_end.messages` keeps only the last retry segment), so it is NOT
 *     evidence about delivery. The run is a real run: it reads as DELIVERED to
 *     this guard, and its kill literal keeps its disclosure distinguishable from
 *     a child that was simply dumb.
 *   - **an ok angle the post-filter emptied** — DELIVERED. The investigation
 *     produced structured content and the operator's own NEVER CLAIM block
 *     removed it; that is the operator's decision, not a no-content run, and
 *     halting on it would throw the run away to enforce a rule about its text.
 *
 * The kill case is why {@link killedAtDispatchBound} suppresses the marker too:
 * one kill gate decides both the wording and the record, so neither can accuse a
 * cap pi-rukas imposed of being the child's own reporting fault.
 */
export function angleDelivered(f: {
  ok?: boolean;
  delivered?: false;
  toolUses: unknown[];
  failure?: string;
  extractedItems?: number;
}): boolean {
  if (f.failure === PLAN_CUT_SHORT_FAILURE) return true;
  if (
    f.delivered === false ||
    f.failure === PLAN_DEGRADED_FAILURE ||
    f.failure === reporterMissingFailure ||
    f.failure?.startsWith("reporter extension missing:") ||
    f.failure === "provider error mid-stream" ||
    f.failure?.startsWith("dispatch failed or timed out")
  ) {
    return false;
  }
  // A kill's zero count is an artefact, not a delivery verdict. Keep this
  // exception ahead of extractedItems; allAnglesFailedHalt still applies its
  // separate cut-plus-kill precedence. An explicit delivery marker still wins.
  if (f.failure === PLAN_KILLED_FAILURE) return true;
  // The barrier's pre-filter count survives NEVER CLAIM and the operator-line
  // stages. A delivered angle can therefore have an empty post-filter array
  // without becoming non-delivering.
  if (f.extractedItems !== undefined) return f.extractedItems > 0;
  // Legacy records have no count; their ok/delivery marker remains the best
  // available evidence.
  return true;
}

/**
 * Whether the record is the prose-only degraded shape rather than a transport
 * failure with its own diagnosis. Absence of `delivered` does not itself mark
 * an angle degraded; legacy records without a failure remain recognisable here
 * for direct rendering, while the cache guard validates marker coherence separately.
 */
export function angleDegraded(f: {
  ok?: boolean;
  delivered?: false;
  failure?: string;
}): boolean {
  return (
    f.delivered === false &&
    !(
      f.failure === "provider error mid-stream" ||
      f.failure?.startsWith("dispatch failed or timed out") ||
      f.failure === reporterMissingFailure ||
      f.failure?.startsWith("reporter extension missing:") ||
      f.failure === PLAN_KILLED_FAILURE ||
      f.failure === PLAN_CUT_SHORT_FAILURE
    )
  );
}

/**
 * The reporter-missing arm's bytes — the child ran and never touched the
 * reporter. Kept as the ONE constant the ladder writes and {@link
 * angleDelivered} compares, so the two spellings of this string cannot drift
 * apart. It is deliberately NOT `reporterMissingError(PLAN_REPORTER_PATH)` (that
 * is the pre-spawn stat failure `allAnglesFailedSpec` matches for its own text):
 * tests pin that the two are distinct, because conflating them would let an
 * all-degraded run claim nothing was ever dispatched.
 */
const reporterMissingFailure =
  "0 report_plan_item calls — reporter may not have loaded (check pi version / --extension)";

export interface AngleFindings {
  name: string;
  ok: boolean;
  text: string;
  /** Structured items from this angle's tool calls (empty = zero valid calls). */
  toolUses: PlanItemKind[];
  /** Why the angle is not ok (timeout / cut / kill at a bound / provider / prose-only / degraded) — rendered, never hidden. */
  failure?: string;
  /** Wall-clock duration and reported model for this investigation child. */
  durationMs?: number;
  model?: string;
  /** Milliseconds this angle ran before a grace cut; absent on every other finding. */
  elapsedMs?: number;
  /** Total grace applied to a cut, including its extension grant. */
  graceMs?: number;
  /** Extension grant included in `graceMs`; zero for a custom grace. */
  extensionMs?: number;
  /**
   * #2703 — the delivery evidence of an angle. ABSENT means delivered, which is
   * exactly the pre-#2703 shape (every angle the barrier wrote before this group
   * existed, and every hand-written fixture). The barrier writes it on one shape
   * only — the degraded angle that made `report_plan_item` calls and extracted
   * nothing schema-valid from them — so the verdict can key on what was
   * DELIVERED while the failure literal still names the child's own tool.
   *
   * `delivered` is the delivery marker; the optional `usage` field below also
   * carries the turns/toolCalls figures read by the degraded reviewer summary.
   * `extractedItems` is recorded independently on every fresh barrier finding;
   * it preserves the pre-filter delivery evidence after NEVER CLAIM or an
   * operator-line stage removes items. Older cache entries may omit it.
   */
  delivered?: false;
  /** Schema-valid items extracted at the barrier, before any post-filter. */
  extractedItems?: number;
  /**
   * The dispatch figures quoted by the degraded reviewer summary. Each absent
   * figure is unknown, not zero; cache-replayed legacy entries may omit usage.
   */
  usage?: Partial<Pick<DispatchUsage, "turns" | "toolCalls" | "cost">>;
}

/** A barrier-imposed cut after the other investigation angles had settled. */
export const PLAN_CUT_SHORT_FAILURE =
  "angle cut short after a bounded grace (the other investigation angles had settled)";

/** One operator-facing detail string for both the report and the drafted body. */
export function angleFailureDetail(
  f: Pick<AngleFindings, "failure" | "elapsedMs" | "graceMs" | "extensionMs">,
): string {
  const base = f.failure ?? "failed";
  if (f.failure !== PLAN_CUT_SHORT_FAILURE) return base;
  const seconds = (ms: number | undefined): string =>
    ms === undefined || !Number.isFinite(ms) || ms < 0
      ? "unknown"
      : `${Number((ms / 1000).toFixed(3))}s`;
  const graceMs = f.graceMs ?? PLAN_STRAGGLER_GRACE_DEFAULT_MS;
  const extensionMs =
    f.extensionMs ??
    (graceMs === PLAN_STRAGGLER_GRACE_DEFAULT_MS ? PLAN_STRAGGLER_EXTENSION_MS : 0);
  return `${base} — elapsed ${seconds(f.elapsedMs)}; grace ${seconds(graceMs)}; extension ${seconds(extensionMs)}`;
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

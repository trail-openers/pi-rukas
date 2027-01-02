/**
 * work-driver-handoff-post — the handoff-emitted event the lean projection
 * builds, and the attention label a park applies to its issue or PR.
 *
 * `gh label add` is idempotent and its exit code is not proof the label is on
 * the target (rate limits, 202 accepted-but-pending writes, an edit that
 * touched the wrong object), so the writer reads the label back through the
 * forge's own view seam and reports what it saw.
 */

import type { Forge } from "./forge.ts";
import { trace } from "./trace.ts";
import type { GateIntegrityEvent } from "./types.ts";
import type { HandoffEmittedEvent } from "./workflow-state-events-handoff.ts";
import type { WorkState } from "./workflow-state.ts";

/** The label a park applies — every writer and the verification reader name the same label. */
export const HANDOFF_LABEL = "needs-human-attention";

/**
 * Read the attention label back from the target the park posted to (issue or
 * PR) via the forge's existing `issueView` / `prView` seam. A read failure is
 * reported as "not applied": a false "applied" in the reply is the worse lie.
 */
export async function verifyHandoffLabel(
  forge: Forge,
  objType: "issue" | "pr",
  targetId: number,
): Promise<boolean> {
  try {
    const view = objType === "pr" ? await forge.prView(targetId) : await forge.issueView(targetId);
    return (view.labels ?? []).some((l) => l.name === HANDOFF_LABEL);
  } catch (err) {
    trace(
      `work-driver: handoff label verification read failed (${objType} #${targetId}): ${(err as Error).message?.slice(0, 160)}`,
    );
    return false;
  }
}

/**
 * Apply the attention label to one target and verify it. True only when the
 * read-back saw the label; every failure path traces and returns false.
 */
export async function applyAttentionLabel(
  forge: Forge,
  objType: "issue" | "pr",
  targetId: number,
  traceLabel: string,
): Promise<boolean> {
  try {
    await forge.labelCreate(HANDOFF_LABEL, "FFAA00").catch(() => {});
    await forge.labelAdd(objType === "pr" ? "mr" : "issue", targetId, HANDOFF_LABEL);
    return await verifyHandoffLabel(forge, objType, targetId);
  } catch (err) {
    trace(`work-driver: ${traceLabel}: ${(err as Error).message?.slice(0, 160)}`);
    return false;
  }
}

/**
 * The driver's own producer of the handoff-emitted event, so a report built by
 * any surface is a real `WorkEvent` the result projection reads the same way.
 * `body` is REQUIRED: it is the bytes the seam judged, and the only copy a
 * headless result can publish without reading a file that may be stale.
 * `state` is REQUIRED: the builder reads the closed-issue decline marker off
 * it, so there is one spelling of "declined" in the producer and one in the
 * reader, and no renderer re-derives it.
 */
export function makeHandoffEmittedEvent(opts: {
  at: number;
  commentUrl: string | undefined;
  labelApplied: boolean;
  /** #2173 (C4) — the producer's decline: a person closed the issue, so the
   *  label was skipped by contract, not by failure. The builder records it
   *  rather than leaving each renderer to infer it from `labelApplied: false`. */
  labelSkipped?: "host-channel" | "issue-closed";
  handoffBodyPath: string;
  body: string;
  bodyRefusal?: string;
  state: Pick<WorkState, "pipelineState">;
  consolidated: boolean;
  consolidatedBranch?: string;
  consolidatedWorkstreams?: string[];
  consolidationReason?: string;
  delivery?: HandoffEmittedEvent["delivery"];
  targetType?: HandoffEmittedEvent["targetType"];
  targetNumber?: number;
  gateIntegrityEvents?: GateIntegrityEvent[];
}): HandoffEmittedEvent {
  const declined =
    opts.labelSkipped === "issue-closed" || opts.state.pipelineState.handoffLabelSkipped === true;
  return {
    kind: "handoff-emitted",
    at: opts.at,
    commentUrl: opts.commentUrl,
    labelApplied: declined ? false : opts.labelApplied,
    ...(opts.labelSkipped === undefined ? {} : { labelSkipped: opts.labelSkipped }),
    handoffBodyPath: opts.handoffBodyPath,
    body: opts.body,
    ...(opts.bodyRefusal === undefined ? {} : { bodyRefusal: opts.bodyRefusal }),
    ...(opts.delivery === undefined ? {} : { delivery: opts.delivery }),
    ...(opts.labelSkipped === undefined ? {} : { labelSkipped: opts.labelSkipped }),
    ...(opts.targetType === undefined ? {} : { targetType: opts.targetType }),
    ...(opts.targetNumber === undefined ? {} : { targetNumber: opts.targetNumber }),
    consolidated: opts.consolidated,
    ...(opts.gateIntegrityEvents === undefined
      ? {}
      : { gateIntegrityEvents: opts.gateIntegrityEvents }),
    ...(opts.consolidatedBranch === undefined
      ? {}
      : { consolidatedBranch: opts.consolidatedBranch }),
    ...(opts.consolidatedWorkstreams === undefined
      ? {}
      : { consolidatedWorkstreams: opts.consolidatedWorkstreams }),
    ...(opts.consolidationReason === undefined
      ? {}
      : { consolidationReason: opts.consolidationReason }),
  };
}

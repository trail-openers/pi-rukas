/**
 * plan-workstream-schema — the names, the fence bound and the echo envelope of
 * the `report_workstream` tool (#1652, #1744, #1756).
 *
 * Import-free on purpose: the transport that reads a child's results imports
 * from here without pulling in any other module graph.
 */

/**
 * The length an `outOfScope` entry is BOUNDED to at the tool boundary (#1744).
 * Exceeding it clips the entry — it has never been a reason to refuse a call.
 */
export const WORKSTREAM_FENCE_MAX = 500;

/** What one over-long `outOfScope` entry was cut to. */
export const FENCE_CLIP_MARKER = " …[clipped]";

/**
 * #1756 round 2 — the ONE key under which a `report_workstream` result's
 * `details` carries the arguments the child recorded.
 */
export const RECORDED_ARGS_DETAILS_KEY = "recordedArgs";

/** The tool name, spelled once: the companion registers it, the transport
 * carries only its results, and the reader judges only its calls. */
export const REPORT_WORKSTREAM_TOOL = "report_workstream";

/**
 * The ONE envelope: what a `report_workstream` result's `details` looks like.
 * The smoke-test helper (`smoke-tests/lib/plan-workstream-calls.ts`) builds it
 * and `spawn-collapse-events.ts` carries it.
 */
export function recordedWorkstreamDetails(args: unknown): { [RECORDED_ARGS_DETAILS_KEY]: unknown } {
  return { [RECORDED_ARGS_DETAILS_KEY]: args };
}

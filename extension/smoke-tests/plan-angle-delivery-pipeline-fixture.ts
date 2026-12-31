/**
 * #2703 AC6 — the pipeline-level dispatch fixtures shared by the all-angles
 * suites, extracted verbatim from `test-plan-angle-delivery-all-angles.ts` when
 * that file passed the §12 size cap.
 *
 * These are the pieces that had to move together to keep the split honest: the
 * per-prompt routing that makes exactly one angle deliver, the fixture call
 * arrays, and the one-barrier-run helper the W2 wording rows and the W5 kill
 * precedence rows both observe. A suite that imports them exercises the REAL
 * pipeline through the same dispatch seam the original file did — it is not a
 * hand-built stand-in for the barrier.
 *
 * Callers own their own offline discipline (`PI_ENSEMBLE_PLAN_CACHE=0`, the
 * vipune/forge/cache stubs, no provider, no live child spawn) and their own
 * `assert` helper, because each suite is run standalone as well as through the
 * registered loop.
 */

import type { MechanicalInventory } from "../src/plan-draft.ts";
import { setPlanDispatch } from "../src/plan-driver.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
import { runInvestigation } from "../src/plan-investigate.ts";
import type { StragglerOptions } from "../src/plan-straggler.ts";

export const DESC =
  "add the angle delivery verdict to the plan pipeline in extension/src/plan-investigate.ts";

/**
 * One barrier run over a hand-written angle shape: every angle child returns
 * `anglePatch` (on top of an ok baseline) with `toolUses`, so the transport arms
 * are one field each and the ladder's verdicts are observed at the barrier
 * rather than hand-built. Used by the W2 wording row and the W5 precedence rows.
 */
export interface BarrierOptions {
  /** Hold this angle until its per-angle signal aborts, for a grace-cut row. */
  holdAngle?: string;
  /** Hold every investigation angle, for the all-cut control. */
  holdAllAngles?: boolean;
  /** A deferred duplicate-risk result, used to prove grace starts after it settles. */
  duplicate?: Promise<unknown>;
  straggler?: StragglerOptions;
  signal?: AbortSignal;
}

export async function barrier(
  toolUses: unknown[],
  anglePatch: Record<string, unknown> = {},
  options: BarrierOptions = {},
): Promise<AngleFindings[]> {
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }, opts?: { signal?: AbortSignal }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0, role: "explore", text: "prose" };
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return options.duplicate ?? Promise.resolve({ ...base });
    }
    const angle = /INVESTIGATION \(angle: ([^,]+),/.exec(spec.prompt)?.[1];
    if (options.holdAllAngles || options.holdAngle === angle) {
      return new Promise((resolve) => {
        const finish = () =>
          resolve({ ...base, ok: false, toolUses: [], exitCode: 137, killCause: "abort" });
        if (opts?.signal?.aborted) finish();
        else opts?.signal?.addEventListener("abort", finish, { once: true });
      });
    }
    return Promise.resolve({ ...base, ...anglePatch, toolUses });
  }) as never;
  const inv: MechanicalInventory = { memory: [], related: [], errors: [] };
  const res = await runInvestigation(dispatch, {} as never, {
    type: "bug",
    descriptor: DESC,
    repoRoot: process.cwd(),
    inv,
    priorContext: [],
    codeIdentifiers: [],
    statFn: async () => ({}),
    ...(options.straggler ? { straggler: options.straggler } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return res.findings;
}

/** A non-reporter tool call, so a child can run without ever touching the reporter. */
export const NON_REPORTER_CALLS = [
  { name: "read", arguments: { path: "extension/src/plan-investigate.ts" } },
  { name: "bash", arguments: { command: "ls" } },
];

/** Reporter calls whose arguments the item schema refuses: raw calls, zero items. */
export const REFUSED = [
  { name: "report_plan_item", arguments: { kind: "not-a-kind", text: "refused", angle: "x" } },
  { name: "report_plan_item", arguments: { kind: "edge-case", text: "  ", angle: "x" } },
];
/** One call the reporter schema admits. */
export const VALID = [
  {
    name: "report_plan_item",
    arguments: {
      kind: "acceptance-criterion",
      text: "the degraded angle is disclosed instead of silently counted as success",
      angle: "x",
    },
  },
];
export const EDGE = [
  {
    name: "report_plan_item",
    arguments: {
      kind: "edge-case",
      text: "a degraded angle never reaches the filed spec unmarked",
      angle: "x",
    },
  },
];

/** Every angle returns `angleToolUses`; the duplicate-risk and gate children answer normally. */
export function installDispatch(angleToolUses: unknown[]): void {
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    }
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        ...base,
        role: "explore",
        text: "DUPLICATE_RISK: none — no overlap",
      });
    }
    return Promise.resolve({
      ...base,
      role: "explore",
      text: "prose summary of the angle's reading of the code",
      toolUses: angleToolUses,
      usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 1, cost: 0.1, turns: 4 },
    });
  }) as never);
}

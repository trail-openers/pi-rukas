/** One fail-closed re-ask for each degraded investigation angle. */
import type { DispatchHost } from "./async-jobs-lifecycle.ts";
import { findingFromDispatch } from "./plan-angle-finding.ts";
import type { PlanChildDuration } from "./plan-child-timing.ts";
import { recordPlanChildDispatch } from "./plan-child-timing.ts";
import { isDegradedFinding } from "./plan-degraded.ts";
import { type AngleFindings, killedAtDispatchBound } from "./plan-findings.ts";
import type { InvestigateDispatch } from "./plan-investigate.ts";
import { capsEnabled, exploreChildBoundMs } from "./spawn-child-bound.ts";
import type { DispatchResult } from "./types.ts";

const REASK_PROMPT =
  "\n\nDEGRADED ANGLE RE-ASK: the previous reply made report_plan_item calls but delivered zero schema-valid items. Re-investigate this angle and report the structured items you can ground; a prose-only answer is not delivery.";

export interface DegradedReaskArgs {
  dispatch: InvestigateDispatch;
  pi: DispatchHost;
  repoRoot: string;
  extraArgs: readonly string[];
  signal?: AbortSignal;
  onChildDuration?: (row: PlanChildDuration) => void;
}

/** Re-ask once per angle, and only while dispatch caps are enabled. */
export async function reaskDegradedAngles(
  angles: readonly { name: string; prompt: string }[],
  findings: readonly AngleFindings[],
  usage: ReadonlyMap<string, DispatchResult | undefined>,
  args: DegradedReaskArgs,
): Promise<{ findings: AngleFindings[]; usage: Map<string, DispatchResult | undefined> }> {
  const out = [...findings];
  const nextUsage = new Map(usage);
  if (!capsEnabled() || args.signal?.aborted) return { findings: out, usage: nextUsage };
  const byName = new Map(angles.map((a) => [a.name, a]));
  const reasked = new Set<string>();
  const candidates: {
    finding: AngleFindings;
    index: number;
    angle: { name: string; prompt: string };
  }[] = [];
  for (let index = 0; index < out.length; index++) {
    const finding = out[index];
    if (!finding || !isDegradedFinding(finding) || reasked.has(finding.name)) continue;
    const angle = byName.get(finding.name);
    if (!angle) continue;
    reasked.add(finding.name);
    candidates.push({ finding, index, angle });
  }
  await Promise.all(
    candidates.map(async ({ finding, index, angle }) => {
      if (args.signal?.aborted) return;
      try {
        const result = await recordPlanChildDispatch(
          () =>
            args.dispatch(
              args.pi,
              {
                role: "explore",
                prompt: `${angle.prompt}${REASK_PROMPT}`,
                cwd: args.repoRoot,
              },
              {
                label: `${`plan-${finding.name}`.slice(0, 23)}r`,
                // PLAN_DISPATCH_TIMEOUT_MS is a wall-clock backstop and remains
                // active with dispatch caps off. The caller skips under caps-off;
                // with caps on, this explicit explore bound is the re-ask's bound.
                childBoundMs: exploreChildBoundMs(),
                ...(args.signal ? { signal: args.signal } : {}),
                extraArgs: args.extraArgs,
                processGroup: true,
              },
            ),
          { name: `${finding.name}r`, kind: "investigation" },
          (row) => args.onChildDuration?.(row),
        );
        const next = findingFromDispatch(finding.name, result);
        if (next.ok && !killedAtDispatchBound(result)) {
          out[index] = {
            ...next,
            ...(finding.durationMs === undefined ? {} : { durationMs: finding.durationMs }),
            ...(finding.model === undefined ? {} : { model: finding.model }),
          };
          nextUsage.set(finding.name, result);
        }
      } catch {
        // The original degraded verdict remains visible if the re-ask cannot run.
      }
    }),
  );
  return { findings: out, usage: nextUsage };
}

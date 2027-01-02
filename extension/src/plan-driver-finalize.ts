/** Final /plan filing, reviewed-cache settlement and result construction. */
import { heldForReview, settlePlanCache } from "./plan-confirm.ts";
import type { MechanicalInventory } from "./plan-draft.ts";
import { buildFinalPlanResult } from "./plan-driver-result.ts";
import { tracePlanRun } from "./plan-dropped-artifact.ts";
import type { InvestigationResult } from "./plan-investigate.ts";
import type { CacheInputs, PlanGitState } from "./plan-investigation-cache.ts";
import { phase5FilingFailure } from "./plan-phase5.ts";
import type {
  PlanDriverInput,
  PlanGap,
  PlanPhaseTiming,
  PlanResult,
  PlanType,
} from "./plan-types.ts";

export interface FinalizePlanRunArgs {
  input: PlanDriverInput;
  type: PlanType;
  title: string;
  finalBody: string;
  descriptor: string;
  context: string | undefined;
  repoRoot: string;
  repoRoots?: readonly string[];
  gitCommonDir?: string;
  rawUnparsedHead?: string;
  timed: <T>(phase: string, fn: () => Promise<T>) => Promise<T>;
  finishTimings: () => PlanPhaseTiming[];
  gitState: PlanGitState | undefined;
  cacheInputs: CacheInputs | undefined;
  inv: MechanicalInventory;
  barrier: InvestigationResult;
  gateRan: boolean;
  gaps: PlanGap[];
  findings: InvestigationResult["findings"];
  capHit: boolean;
  capReason: PlanResult["capReason"];
  residualForDisclosure: PlanGap[];
  priorContext: { source: string; fact: string }[];
  angleDisclosure: Pick<PlanResult, "failedAngles" | "degradedAngles">;
  compacted: boolean;
  droppedListFile: string | undefined;
  targetIdentity?: string;
  dryRun: boolean | undefined;
  missReason: string | undefined;
  reused: { ageMs: number } | undefined;
}

/** Phase 5 through the final result, kept out of the orchestration-sized driver. */
export async function finalizePlanRun(a: FinalizePlanRunArgs): Promise<PlanResult> {
  const {
    input,
    type,
    title,
    finalBody,
    descriptor,
    context,
    repoRoot,
    repoRoots,
    gitCommonDir,
    rawUnparsedHead,
    timed,
    finishTimings,
    gitState,
    cacheInputs,
    inv,
    barrier,
    gaps,
    findings,
    capHit,
    capReason,
    residualForDisclosure,
    angleDisclosure,
    compacted,
    droppedListFile,
    targetIdentity,
    dryRun,
    missReason,
    reused,
  } = a;
  const resolvedGaps = a.gateRan ? gaps : [];
  const held = heldForReview(input, missReason, title, finalBody, targetIdentity);
  const asDryRun = dryRun || !!held;

  // Phase 5 — file (unless dryRun OR the cap routed to surface). D2: the cap-routing to
  // "surface" (a CRITICAL remains — the CRITICAL-only terminal rule, #664 transposed)
  // does NOT file. D7: the filing failure is DISCRIMINATED and carried on the result, and
  // the operator-visible text (plan-tool.ts) surfaces the reason including the forge
  // stderr without requiring PI_ENSEMBLE_DEBUG. Cap-skip and filing: plan-phase5.ts.
  const { issueUrl, issueNumber, filingFailure, keptSpec } = await phase5FilingFailure({
    capReason,
    dryRun: asDryRun,
    title,
    descriptor,
    finalBody,
    context,
    originalSha256: input.original?.sha256,
    repoRoot,
    rawUnparsedHead,
    labels: input.labels,
    hygiene: {
      repoRoot,
      repoRoots,
      gitCommonDir,
      provenance: input.provenance,
      original: input.original,
    },
    timed,
  });
  if (filingFailure?.reason === "home-path-in-public-text") {
    return buildFinalPlanResult({
      type,
      title: "plan not filed",
      spec: "(not filed — home path in public text)",
      gaps: [],
      priorContext: [],
      filingFailure,
      asDryRun,
      timings: finishTimings(),
    });
  }

  // #1043: every dry run that reached the end is cached with its reviewed spec
  // (the earlier "successful dry run only" rule was superseded); a filed run
  // consumes the entry (plan-confirm.ts settlePlanCache). #1854: the entry also
  // records the repository it was reviewed FOR, so a confirm aimed at another one
  // is named as such instead of surfacing as an opaque digest mismatch.
  await settlePlanCache(gitState, cacheInputs, {
    dryRun: asDryRun,
    issueUrl,
    filingFailure,
    inventory: inv,
    barrier,
    gaps: resolvedGaps,
    title,
    spec: finalBody,
    priorContext: a.priorContext.slice(0, 15),
    ...angleDisclosure,
    // #1377: the reviewed entry records what the filing would send beyond the
    // body, so the verbatim confirm files the same labels and provenance.
    labels: input.labels,
    provenance: input.provenance,
    target: targetIdentity,
  });

  // #633: angles AND how many produced structured items (plan-dropped-artifact.ts).
  tracePlanRun({ type, findings, gaps, issueUrl, dryRun: !!dryRun, capReason });

  return buildFinalPlanResult({
    type,
    title,
    spec: finalBody,
    gaps: resolvedGaps,
    priorContext: a.priorContext.slice(0, 15),
    issueUrl,
    capHit,
    capReason,
    residualForDisclosure,
    filingFailure,
    ...angleDisclosure,
    compacted,
    issueNumber,
    // #2940: the kept spec is named by the report whatever the create did.
    keptSpec,
    // #1854: the destination + the digest inputs (plan-driver-result.ts).
    targetIdentity,
    labels: input.labels,
    provenance: input.provenance,
    template: input.template?.sha256,
    original: input.original?.sha256,
    asDryRun,
    // #1383: the durable full dropped list, so plan-tool.ts names real bytes.
    droppedListFile,
    investigationReused: reused ? { ageMs: reused.ageMs } : undefined,
    reviewedSpecChanged: held,
    timings: finishTimings(),
  });
}

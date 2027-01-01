/** Settle the reviewed cache and build the final /plan result. */
import { settlePlanCache } from "./plan-confirm.ts";
import type { MechanicalInventory } from "./plan-draft.ts";
import { buildFinalPlanResult } from "./plan-driver-result.ts";
import { tracePlanRun } from "./plan-dropped-artifact.ts";
import type { FilingFailure } from "./plan-filing.ts";
import type { InvestigationResult } from "./plan-investigate.ts";
import type { CacheInputs, PlanGitState } from "./plan-investigation-cache.ts";
import type { PlanProvenance } from "./plan-provenance.ts";
import type {
  PlanDriverInput,
  PlanGap,
  PlanPhaseTiming,
  PlanResult,
  PlanType,
} from "./plan-types.ts";

export interface FinalizePlanRunArgs {
  git: PlanGitState | undefined;
  inputs: CacheInputs | undefined;
  input: PlanDriverInput;
  type: PlanType;
  findings: InvestigationResult["findings"];
  dryRun: boolean;
  traceDryRun: boolean;
  issueUrl?: string;
  issueNumber?: number;
  filingFailure?: FilingFailure;
  keptSpec?: string;
  inventory: MechanicalInventory;
  barrier: InvestigationResult;
  gaps: PlanGap[];
  title: string;
  spec: string;
  priorContext: { source: string; fact: string }[];
  failedAngles?: { name: string; detail: string }[];
  capHit: boolean;
  capReason: PlanResult["capReason"];
  residualForDisclosure: PlanGap[];
  compacted: boolean;
  droppedListFile?: string;
  reused?: { ageMs: number };
  held?: { reason: string; filingFailure?: FilingFailure };
  targetIdentity?: string;
  provenance?: PlanProvenance;
  timings: () => PlanPhaseTiming[];
}

export async function finalizePlanRun(a: FinalizePlanRunArgs): Promise<PlanResult> {
  await settlePlanCache(a.git, a.inputs, {
    dryRun: a.dryRun,
    issueUrl: a.issueUrl,
    filingFailure: a.filingFailure,
    inventory: a.inventory,
    barrier: a.barrier,
    gaps: a.gaps,
    title: a.title,
    spec: a.spec,
    priorContext: a.priorContext,
    failedAngles: a.failedAngles,
    labels: a.input.labels,
    provenance: a.provenance,
    target: a.targetIdentity,
  });
  tracePlanRun({
    type: a.type,
    findings: a.findings,
    gaps: a.gaps,
    issueUrl: a.issueUrl,
    dryRun: a.traceDryRun,
    capReason: a.capReason,
  });
  return buildFinalPlanResult({
    type: a.type,
    title: a.title,
    spec: a.spec,
    gaps: a.gaps,
    priorContext: a.priorContext,
    issueUrl: a.issueUrl,
    capHit: a.capHit,
    capReason: a.capReason,
    residualForDisclosure: a.residualForDisclosure,
    filingFailure: a.filingFailure,
    failedAngles: a.failedAngles,
    compacted: a.compacted,
    issueNumber: a.issueNumber,
    keptSpec: a.keptSpec,
    targetIdentity: a.targetIdentity,
    labels: a.input.labels,
    provenance: a.provenance,
    template: a.input.template?.sha256,
    original: a.input.original?.sha256,
    asDryRun: a.dryRun,
    droppedListFile: a.droppedListFile,
    investigationReused: a.reused ? { ageMs: a.reused.ageMs } : undefined,
    reviewedSpecChanged: a.held?.filingFailure ? undefined : a.held,
    timings: a.timings(),
  });
}

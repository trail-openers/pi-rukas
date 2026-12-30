/**
 * plan-phase5 — the compiled /plan pipeline's Phase 5: the cap-skip
 * routing for the DISCRIMINATED filing failure + the single filing pass.
 *
 * Moved from plan-driver.ts along the 500-line seam (AGENTS.md §12) —
 * code only, the comments verbatim, so the driver keeps the Phase 5
 * section header as the orchestration-visible seam.
 */
import {
  type FilingFailure,
  type FilingResult,
  fileIssue,
  getPlanForge,
  planForgeFor,
} from "./plan-filing.ts";
import { labelGate } from "./plan-labels.ts";
import type { PlanDriverInput, PlanResult } from "./plan-types.ts";
import { validateFinalSpec } from "./plan-validate.ts";

export interface Phase5Args {
  capReason: string | undefined;
  dryRun?: boolean;
  title: string;
  descriptor?: string;
  finalBody: string;
  /** The operator context: its NEVER CLAIM block is re-checked on the final body (#1043). */
  context?: string;
  /** The hash of the original request kept in the body (`plan --original`); absent = none. */
  originalSha256?: string;
  repoRoot: string;
  rawUnparsedHead?: string;
  /**
   * #1377: labels to create the issue with. Checked against the repo's label
   * list BEFORE the create call (a missing label halts filing, nothing is filed
   * and no label is created); passed to the forge so the issue carries them from
   * its first moment. Empty/absent → the pre-#1377 code path exactly.
   */
  labels?: string[];
  timed: <T>(phase: string, fn: () => Promise<T>) => Promise<T>;
}

/** Map the driver's inputs to the filing phase without leaking pipeline state into it. */
export async function fileDriverPhase5(
  input: PlanDriverInput,
  title: string,
  finalBody: string,
  capReason: PlanResult["capReason"],
  asDryRun: boolean,
  repoRoot: string,
  rawUnparsedHead: string | undefined,
  timed: Phase5Args["timed"],
): Promise<Phase5Result> {
  return phase5FilingFailure({
    capReason,
    dryRun: asDryRun,
    title,
    descriptor: input.descriptor,
    finalBody,
    context: input.context,
    originalSha256: input.original?.sha256,
    repoRoot,
    rawUnparsedHead,
    labels: input.labels,
    timed,
  });
}

export interface Phase5Result {
  issueUrl?: string;
  /** #1377: the filed issue's number, when the forge response carried one. */
  issueNumber?: number;
  filingFailure?: FilingFailure;
  /**
   * #2940: the file the drafted spec was kept at before the create call, named by
   * every failure report so a refused filing is recoverable.
   */
  keptSpec?: string;
}

/**
 * Phase 5 — file (unless dryRun OR the cap routed to surface). D2: when
 * the cap routed to "surface" (CRITICAL remaining — the CRITICAL-only
 * terminal rule, #664 transposed), do NOT file — surface to the operator. D7: the filing failure is DISCRIMINATED and
 * carried on the result; the operator-visible text (plan-tool.ts) surfaces
 * the reason including the forge stderr, without requiring PI_ENSEMBLE_DEBUG.
 * #1132: the cap no longer routes to surface. Still-blocking CRITICAL points are
 * filed in the body as open points, so the iteration cap does not prevent filing.
 */
export async function phase5FilingFailure(args: Phase5Args): Promise<Phase5Result> {
  let issueUrl: string | undefined;
  let issueNumber: number | undefined;
  let filingFailure: FilingFailure | undefined;
  let keptSpec: string | undefined;
  // The cap-based skips set filingFailure REGARDLESS of dryRun: they are
  // policy, and the NOT-FILEABLE head + FILING STATUS must render on a dry
  // run too (hiding a halt behind dryRun is the #647 C1 defect).
  if (args.capReason === "review-unparseable") {
    // Fail closed: nothing was reviewed, so nothing files. The raw head
    // travels so parser-vs-prompt drift is diagnosable, never silent.
    filingFailure = {
      reason: "review-unparseable",
      detail: `the gap-gate review could not be parsed (no structured findings and no verdict, after one strict retry) — the spec was NOT reviewed and was not filed. Re-run start_plan_driver to retry the gate. Raw reviewer output head: ${args.rawUnparsedHead ?? "(unavailable)"}`,
    };
  } else if (args.capReason === "gate-unavailable") {
    // Deliberate skip: the gate dispatch failed — no reviewer saw the spec.
    filingFailure = {
      reason: "gate-unavailable",
      detail:
        "the gap-gate dispatch failed — no reviewer ever saw the spec, so it was not filed (re-run start_plan_driver after the gate failure is addressed)",
    };
  } else {
    // #1043: the final-spec checks run on every path that would file, a dry run
    // included, so a dry run's fileability already reflects them.
    const check = validateFinalSpec(args.title, args.finalBody, args.context, args.originalSha256);
    if (!check.ok) {
      filingFailure = {
        reason: "draft-invalid",
        detail: `the final spec failed deterministic checks, so it was not filed: ${check.problems.join("; ")}`,
      };
    } else if (!args.dryRun) {
      // #1043: ONE "filing" timed phase, sequenced inside it — the label
      // existence check, then the create call. Appending two "filing" entries
      // would double the phase in the operator-visible timings line for a path
      // that has nothing to do with a second filing.
      //
      // #1377: the forge is resolved ONCE and the same adapter object answers
      // both the label read and the create call. Resolving twice would pay two
      // `detectForge` git reads for one filing and — with a stubbed seam — let
      // the gate and the create disagree about which forge they are on.
      const resolver = getPlanForge() ?? (() => planForgeFor(args.repoRoot));
      const labels = args.labels ?? [];
      const fr = await args.timed("filing", async () => {
        const forge = await resolver();
        if (!forge) {
          // Same discriminated reason `fileIssue` gives for an unresolved forge:
          // the gate has nothing to ask, and guessing would be worse than the
          // skip the create path already reports.
          const unresolved: FilingResult = { failure: { reason: "forge-unresolved" } };
          return unresolved;
        }
        const gate = await labelGate(labels, forge);
        if (gate) return { failure: gate };
        return fileIssue(
          args.repoRoot,
          args.title,
          args.finalBody,
          () => Promise.resolve(forge),
          { labels },
          args.descriptor,
        );
      });
      issueUrl = fr.url;
      issueNumber = fr.number;
      filingFailure = fr.failure;
      keptSpec = fr.keptSpec;
    }
  }
  return { issueUrl, issueNumber, filingFailure, keptSpec };
}

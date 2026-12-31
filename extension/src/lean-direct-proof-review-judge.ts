/**
 * lean-direct-proof-review-judge — running one review's findings, split out of
 * `lean-direct-proof-review.ts` along the same seam the arms and the record were split on: the step
 * body reads the child and its replies; this judges the findings it named.
 *
 * Two rules of the loop are the reason it is a module and not a helper in the step: a finding red at
 * the head is asked once more at the BASE in a second tree opened only when some finding needs it (so
 * the tree's lifecycle, and its `finally`, belong to the loop, not the step), and a stop is remembered
 * rather than thrown so what was proven BEFORE it still rides the reason. Both facts come back to the
 * step, which is the only thing that decides what a review is — `done` or `review incomplete`.
 */
import type { ProofEvidence } from "./lean-direct-proof-record.ts";
import {
  PROOF_MAX_FINDINGS,
  type ProofFinding,
  type ProofVerdict,
  ROOTED_CHECK,
  ROOTED_COMMAND,
  atBase,
  commandNamesRoot,
  proveFinding,
} from "./lean-direct-proof-review-checks.ts";
import { closeScratch, layChecks, openScratch } from "./lean-direct-proof-review-tree.ts";
import { proveWithRunner } from "./lean-direct-proof-runner.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";

/** What one review's findings came to, and where the loop stopped. */
export interface JudgeRun {
  /** Findings read to a verdict, in the order they were judged — the certificate reads these. */
  judged: Judged[];
  /** Why the loop stopped early, or `undefined` when it read every finding. */
  stop?: string;
}

/**
 * Judge every finding of one review: three runs at the head, then the base for one that came back red.
 *
 * `refused` is the step's own reading of a finding its check PATH refused (the step holds the path
 * notes); a refusal is a verdict, never a re-run. The evidence holder's `headRuns`/`baseRuns` are the
 * rows the driver's per-check record is built from, taken here so the record and the disclosure
 * describe the same runs.
 */
export async function judgeFindings(
  deps: ReviewDeps,
  o: {
    repoRoot: string;
    scratch: string;
    head: string;
    base: string;
    findings: readonly ProofFinding[];
    /** The check files laid at the head, which are laid again at the base. */
    checks: ReadonlyMap<string, Buffer>;
    refusals: ReadonlyMap<ProofFinding, { rule: string; why: string }>;
    refused: (f: ProofFinding) => ProofVerdict;
    /** The project's `verify.test` template, when it has one (`lean-direct-proof-runner.ts`). */
    testRunner: string | undefined;
    env: NodeJS.ProcessEnv;
    clock: Parameters<typeof atBase>[2]["clock"];
    evidence: ProofEvidence;
    /** The head this one repairs (`repairedFrom`): what was wrong there already is not the repair's. */
    repaired?: string;
    /** The step's dispatch rows: a tree the loop cannot reset is an infra throw the step bills. */
    rows?: DispatchUsageRow[];
  },
): Promise<JudgeRun> {
  const judged: Judged[] = [];
  const {
    repoRoot,
    scratch,
    head,
    base,
    findings,
    checks,
    refusals,
    refused,
    env,
    clock,
    evidence,
  } = o;
  if (!(await layChecks(deps, repoRoot, scratch, head, checks)))
    throw new ReviewInfraError(`could not reset the scratch tree to ${head}`, o.rows);
  // A finding red at the head is asked once more at the BASE, in a second tree made only when the
  // first one needs it: green there is a regression, red there too is `redAtBase`; both are disclosed.
  let baseTree: string | undefined;
  const atBaseOf = async (finding: ProofFinding): Promise<ProofVerdict> => {
    if (baseTree === undefined) {
      baseTree = `${scratch}-base`;
      if (
        !(await openScratch(deps, repoRoot, baseTree, base)) ||
        !(await layChecks(deps, repoRoot, baseTree, base, checks))
      )
        // Nobody knows what main does with this check, so the review did not finish.
        return {
          proven: true,
          stopped: "the base tree could not be made",
          why: "at base: the base tree could not be made",
        };
    }
    const b = await atBase(baseTree, finding, { env, clock, runs: evidence.baseRuns(finding) });
    if (b.kind === "stopped") return { proven: true, stopped: b.why, why: `stopped: ${b.why}` };
    return b.kind === "unrunnable"
      ? { proven: true, why: `at base: ${b.why}` }
      : { proven: true, regression: b.kind === "green", why: b.why };
  };
  let stop: string | undefined;
  try {
    for (const [i, finding] of findings.entries()) {
      const refusal = refusals.get(finding);
      const runs = evidence.headRuns(finding);
      let verdict: ProofVerdict =
        refusal?.rule === "tracked" || (refusal !== undefined && i < PROOF_MAX_FINDINGS)
          ? refused(finding)
          : i < PROOF_MAX_FINDINGS && commandNamesRoot(scratch, finding.command)
            ? { proven: false, refused: true, why: ROOTED_COMMAND }
            : i < PROOF_MAX_FINDINGS &&
                commandNamesRoot(scratch, checks.get(finding.check)?.toString("utf8") ?? "")
              ? { proven: false, refused: true, why: ROOTED_CHECK }
              : i < PROOF_MAX_FINDINGS
                ? await proveWithRunner(finding, o.testRunner, runs, () =>
                    proveFinding(scratch, finding, { env, clock, runs }),
                  )
                : {
                    proven: false,
                    notRun: true,
                    why: `over the cap of ${String(PROOF_MAX_FINDINGS)} checks, not run`,
                  };
      if (verdict.proven && verdict.stopped === undefined && verdict.regression === undefined)
        verdict = await atBaseOf(finding);
      judged.push({ finding, verdict });
      if (verdict.stopped !== undefined) {
        stop = verdict.stopped;
        break;
      }
    }
  } finally {
    if (baseTree !== undefined) closeScratch(baseTree);
  }
  // The review before the repair read that head whole and named what holds it, and those checks are run
  // again apart from these. A HIGH that head already had would hold the change over a new subject on
  // every round, so it is listed. Anything but the same red there leaves the finding as it is.
  const late = (j: Judged): boolean => j.verdict.proven && j.finding.severity === "HIGH";
  if (o.repaired !== undefined && stop === undefined && judged.some(late))
    if (await layChecks(deps, repoRoot, scratch, o.repaired, checks))
      for (const [i, j] of judged.entries())
        if (late(j) && (await atBase(scratch, j.finding, { env, clock })).kind === "red")
          judged[i] = { ...j, verdict: { ...j.verdict, beforeRepair: true } };
  return { judged, ...(stop === undefined ? {} : { stop }) };
}

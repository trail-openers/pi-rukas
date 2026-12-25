/**
 * lean-ready-facts — what the `review` step records for the ready verdict (`lean-ready-verdict.ts`): how far
 * the review came, the ticket's criteria, and the changed paths a person has to merge. Facts only, read from
 * what the proof review left behind and from local git. A fact that could not be read is left out.
 */
import { type ProofFacts, isGateFile } from "./lean-direct-certificate-read.ts";
import { heldPath } from "./lean-land-grant.ts";
import type { ReadyFields } from "./lean-ready-verdict.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { specFor } from "./lean/spec-for.ts";
import { gitQuiet } from "./lean/specify-reset.ts";

export async function reviewReady(
  { repoRoot, run }: HandlerCtx,
  deps: ReviewDeps,
  facts: ProofFacts,
): Promise<Pick<ReadyFields, "readyFacts">> {
  const { head, issueBody, judged = [] } = facts;
  if (head === undefined) return {};
  const spec = issueBody === undefined ? undefined : specFor(issueBody, run);
  const argv = ["diff", "--name-only", "--no-renames", "-z", run.baseSha, head];
  const diff = await gitQuiet(deps.exec, repoRoot, argv);
  const held = await heldPath(repoRoot, run.baseSha, facts.protectedPaths ?? []).catch(
    () => undefined,
  );
  const regressions = judged.filter((j) => j.verdict.proven && j.verdict.regression === true);
  return {
    readyFacts: {
      head,
      complete: facts.complete === true && facts.refMoved !== true,
      regressions: regressions.length,
      // A check that is red at the base too proves no regression, but a missing feature looks the same.
      unproven: judged.filter(
        (j) => !regressions.includes(j) && ["CRITICAL", "HIGH"].includes(j.finding.severity),
      ).length,
      unrun: judged.filter((j) => j.verdict.refused === true || j.verdict.notRun === true).length,
      ...(spec?.ok
        ? { criteria: spec.spec.criteria.map(({ id, verify }) => ({ id, verify })) }
        : {}),
      ...(diff === undefined || held === undefined
        ? {}
        : {
            heldPaths: diff.stdout
              .split("\0")
              .filter((p) => p !== "" && (isGateFile(p) || held(p))),
          }),
    },
  };
}

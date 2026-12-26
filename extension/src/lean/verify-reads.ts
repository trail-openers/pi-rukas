/**
 * The reads a verify run makes OUTSIDE its own verdict, extracted from `verify.ts` so the
 * gate's control flow stays the biggest thing in its file.
 *
 * Three things live here and none of them decides a colour:
 *
 * - `verifyCmdAtHead` reads the project's committed `.pi/verify-cmd`, where an absent file is
 *   "the project configured nothing" and any other failed read is infrastructure.
 * - `specCriteriaFor` reads the issue's `pi-spec` block for the `command` criteria, where a spec
 *   the gate cannot read is infrastructure and a block with no `command` criterion is an
 *   ordinary run that asked for nothing.
 * - `commandsFailedAsExecuted` re-expresses a command criterion's outcome as the same `Executed`
 *   shape the tiers produce, so one `firstFailure` judges tests, tiers and criteria together.
 *
 * `VerifyInfraError` is thrown by the code here and by the caller in the same breath, so it is
 * imported rather than re-declared: two error classes that both mean "this machine could not
 * answer" is how a run starts treating one as a verdict.
 */
import { trace } from "../trace.ts";
import { specFor } from "./spec-for.ts";
import { NO_BLOCK_RULE, readiness } from "./spec.ts";
import type { Criterion } from "./spec.ts";
import type { ContractSource } from "./state-derived-spec.ts";
import { oneLine } from "./text-fence.ts";
import type { CommandCriteriaOutcome } from "./verify-commands.ts";
import type { Executed } from "./verify-steps.ts";
import { VerifyInfraError } from "./verify-types.ts";

/**
 * The `command` criteria the run must preserve, read from the issue's spec block.
 *
 * A spec the gate cannot read is infrastructure and THROWS: silently running no criteria would
 * let a broken forge read produce a ready PR over unchecked criteria. Only a body that parsed
 * and holds no `command` criterion is "none". A body with NO `pi-spec` block at all is the same
 * ordinary case: `publish` is the step that refuses a contractless issue.
 */
export async function specCriteriaFor(
  deps: { fetchIssueBody: (repoRoot: string, issue: number) => Promise<string> },
  repoRoot: string,
  issue: number,
  run: ContractSource = {},
): Promise<Criterion[]> {
  const body = await deps.fetchIssueBody(repoRoot, issue).catch((err: unknown) => {
    throw new VerifyInfraError(
      `could not read the issue's spec for the command criteria: ${(err as Error)?.message ?? String(err)}`,
    );
  });
  // The accessor, so a derived run is graded against its own criteria. The one
  // reason this reader treats as "nothing to run" stays the missing-block reason,
  // and its trace line is today's.
  const read = specFor(body, run);
  if (!read.ok) {
    if (read.reason !== NO_BLOCK_RULE)
      throw new VerifyInfraError(
        `the issue's spec could not be read for the command criteria: ${read.reason}`,
      );
    trace("lean/verify: no command criteria — the issue carries no pi-spec block");
    return [];
  }
  // A spec that parses but is not runnable is a spec the gate cannot act on: two criteria
  // sharing one id, for example, mean the record keys two verdicts on one slot and one reason
  // silently stands for both. `specify` gates the run on this same judgement, so re-reading it
  // here is the rule applied where its violation would otherwise be invisible.
  const unready = readiness(read.spec);
  if (unready.length > 0)
    throw new VerifyInfraError(
      `the issue's spec is not ready for the command criteria: ${oneLine(unready.join("; "), 300)}`,
    );
  return read.spec.criteria;
}

/**
 * A failed `command` criterion as an `Executed` so it routes through the same `firstFailure` as
 * the frozen tests and the tiers: `fail` is a verdict, and an infra result never reaches here
 * because `commandCriteriaOutcome` throws it.
 */
export function commandsFailedAsExecuted(outcome: CommandCriteriaOutcome): Executed {
  return outcome.failed === undefined ? { kind: "pass" } : { kind: "fail", reason: outcome.failed };
}

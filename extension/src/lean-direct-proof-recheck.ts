/**
 * lean-direct-proof-recheck — the checks an earlier review of this run held the head over, run again by
 * the driver at the repaired head.
 *
 * A second reviewer may simply not find the same fault again, so its silence says nothing about it. A
 * finding is settled only when its own check, in the bytes that proved it, now passes on every run;
 * anything else — still red, not runnable any more, too long to have been kept whole — still holds.
 */
import { PROOF_CHECK_TEXT_MAX, type ProofBlocking } from "./lean-direct-fields.ts";
import type { ProofRunRecord } from "./lean-direct-proof-record.ts";
import {
  PROOF_RUNS,
  type ProofClock,
  type ProofFinding,
  proveFinding,
} from "./lean-direct-proof-review-checks.ts";
import { layChecks } from "./lean-direct-proof-review-tree.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import type { Step } from "./lean/state.ts";

/** Every finding an earlier review of this run held a head over, each once. */
export function earlierBlocking(steps: readonly Step[]): ProofBlocking[] {
  const rows = steps.flatMap((s) => s.outcome?.proofBlocking ?? []);
  return [...new Map(rows.map((row) => [JSON.stringify(row), row])).values()];
}

/** The earlier findings that still hold at `head`; the scratch tree is left clean at `head`. */
export async function stillHeld(
  deps: ReviewDeps,
  steps: Step[],
  o: { repoRoot: string; scratch: string; head: string; env: NodeJS.ProcessEnv; clock: ProofClock },
): Promise<Judged[]> {
  const rows = earlierBlocking(steps);
  const held: Judged[] = [];
  for (const row of rows) {
    const { checkText } = row;
    const finding: ProofFinding = {
      severity: row.severity,
      claim: row.claim,
      check: row.check,
      command: row.command,
      checkText: row.checkText,
    };
    const checks = new Map([[row.check, Buffer.from(checkText)]]);
    let passed = 0;
    let why = "its check was not kept whole";
    const whole = checkText !== "" && checkText.length < PROOF_CHECK_TEXT_MAX;
    while (whole && passed < PROOF_RUNS) {
      const runs: ProofRunRecord[] = [];
      if (!(await layChecks(deps, o.repoRoot, o.scratch, o.head, checks))) {
        why = "its check could not be laid";
        break;
      }
      why = (await proveFinding(o.scratch, finding, { env: o.env, clock: o.clock, runs })).why;
      if (runs[0]?.exit !== 0) break;
      passed++;
    }
    if (passed < PROOF_RUNS)
      held.push({
        finding,
        verdict: {
          proven: true,
          ...(row.regression === undefined ? {} : { regression: row.regression }),
          why: `not repaired: ${why}`,
        },
      });
  }
  if (rows.length > 0 && !(await layChecks(deps, o.repoRoot, o.scratch, o.head, new Map())))
    throw new ReviewInfraError(`could not reset the scratch tree to ${o.head}`);
  return held;
}

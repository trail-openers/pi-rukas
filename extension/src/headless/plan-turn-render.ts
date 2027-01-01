/** Operator-facing text and early hygiene refusals for planning-session turns. */
import type { PlanResult } from "../plan-types.ts";
import { EXIT } from "./exit-code.ts";
import type { PlanQuestion, TurnStatus } from "./plan-session.ts";
import type { VerbContext, VerbOutcome } from "./verb.ts";

/** Render a hygiene halt without starting a session lock or a pipeline. */
export function hygieneTurnOutcome(
  result: PlanResult,
  ctx: VerbContext,
  session?: { id: string; turn?: number },
): VerbOutcome {
  const exitCode = EXIT.refused;
  ctx.host.sendUserMessage(`plan: turn failed (exit ${exitCode})`, { deliverAs: "steer" });
  return {
    exitCode,
    doc: {
      subcommand: "plan",
      mode: "turn",
      exitCode,
      ...result,
      status: "failed",
      ...(session ? { session } : {}),
      text: turnTextOf("failed", result, []),
      questions: [],
      ...(result.filingFailure ? { failure: result.filingFailure } : {}),
    },
  };
}

export function turnTextOf(status: TurnStatus, r: PlanResult, questions: PlanQuestion[]): string {
  switch (status) {
    case "question":
      return `The plan needs answers before it can be drafted (${questions.length} question${questions.length === 1 ? "" : "s"}).`;
    case "stub-title":
      return `The descriptor produced only a type-word title. Re-run with a descriptor that names the change (${r.filingFailure?.detail ?? "stub-title"}).`;
    case "shown":
      return questions.length > 0
        ? `Drafted plan: ${r.title}. It has ${questions.length} open point${questions.length === 1 ? "" : "s"}: answer them, ask for changes, or confirm to file it as it is.`
        : `Drafted plan: ${r.title}. Ask for changes, or confirm to file it.`;
    case "duplicate-risk":
      return "The plan looks like a duplicate of open work. Answer to explain why it is not, or stop here.";
    case "filed-comment-failed":
      return `The plan was filed as ${r.issueUrl ?? "an issue"} but its full-text comment could not be posted${
        r.keptSpec ? `; the complete spec is kept at ${r.keptSpec}` : ""
      }. Do not file it again — post the kept spec as a comment on the issue.`;
    case "failed":
      return `The turn failed (${r.filingFailure?.reason ?? "no reviewed spec"}). Run it again with --retry.`;
  }
}

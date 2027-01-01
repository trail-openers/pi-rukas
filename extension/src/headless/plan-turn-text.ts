import type { PlanResult } from "../plan-types.ts";
/** Operator-facing text for one headless plan turn. */
import type { PlanQuestion, TurnStatus } from "./plan-session.ts";

export function textOf(status: TurnStatus, r: PlanResult, questions: PlanQuestion[]): string {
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
    case "policy-skip":
      return "The plan was not filed by policy because private home-path text remains; nothing was filed.";
    case "failed":
      return `The turn failed (${r.filingFailure?.reason ?? "no reviewed spec"}). Run it again with --retry.`;
  }
}

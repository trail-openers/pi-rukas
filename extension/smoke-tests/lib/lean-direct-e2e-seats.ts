/**
 * lib/lean-direct-e2e-seats — the answers the offline shim gives the review step.
 *
 * The #2676 end-to-end row drives a real lean run through the production start path. The review
 * step's children are answered here without a model, while the remaining review wiring stays
 * production. The stub `pi` also speaks Pi's RPC for the reviewer path: it emits one `agent_end`
 * that done-detection reads and then waits for stdin close. `read -r` is load-bearing because the
 * default IFS swallows the tab that separates JSON keys.
 */
import type { DispatchResult } from "../../src/types.ts";

/** The clean proof-review reply the reviewer seat answers with. */
export const E2E_VERDICT_TEXT = "REVIEW: DONE";

/** The clean ticket-review reply the verb stub answers with. */
export const E2E_TICKET_VERDICT_TEXT = "VERDICT: APPROVED\nNo blocking findings.";

/** The dispatch cost a stubbed child reports: real fields, all accounted for. */
function stubUsage(input: number, output: number): DispatchResult["usage"] {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    turns: 1,
    toolCalls: 0,
    toolErrors: 0,
  };
}

/** The fixer's answer: a completed child that changed nothing, which the step routes as no-change. */
export function e2eFixerAnswer(role: string): DispatchResult {
  return {
    role,
    ok: true,
    text: "no change needed",
    toolUses: [],
    ms: 1,
    exitCode: 0,
    usage: stubUsage(2, 2),
  };
}

/** The proof reviewer's clean answer; only the reviewer seat uses this grammar. */
export function e2eReviewerAnswer(role: string): DispatchResult {
  return { ...e2eFixerAnswer(role), text: E2E_VERDICT_TEXT };
}

/**
 * The RPC line a stub `pi` must print so the harness closes the child's stdin.
 *
 * Shape-checked against `PiJsonEvent`'s discriminator: the harness fires done-detection on
 * `type: "agent_end"` whose `messages[]` carry an assistant turn, and collapses exactly that into the
 * dispatch result's text.
 */
export function e2eAgentEndLine(text: string): string {
  return JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });
}

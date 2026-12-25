/**
 * lib/lean-direct-e2e-seats — the answers the offline shim gives the review step.
 *
 * The #2676 end-to-end row drives a real lean run through the production start path, and the whole
 * run goes through the real review step except for the three calls that would buy a model: the
 * six-lens pass, one round of the adversarial gate, and the fixer. All three are supplied here,
 * through the seams `ReviewDeps` declares for tests (`lens`, `adversarial`, `dispatch`), and each
 * returns the layer's OWN shape so nothing downstream can tell the difference from a round that ran.
 *
 * The gate's reviewer answers through the REAL `runAdversarialLoop` in `review-deps.ts`, which builds
 * its own dispatch closure and calls `spawnSpecialist` directly — a seam `ReviewDeps` does not reach,
 * so the row answers it the way the child would: a stub `pi` that speaks Pi's RPC, emitting one
 * `agent_end` the harness's done-detection reads and then waiting for the stdin close that event
 * triggers. `read -r` is load-bearing: the default IFS swallows the tab that separates JSON keys.
 * Without it the line parses as nothing, done-detection never fires, and the child sits until the
 * spawn bound kills it.
 */

/** The verdict a stubbed reviewer answers with, and the line the loop's parser reads. */
export const E2E_VERDICT_TEXT = "VERDICT: APPROVED\nNo blocking findings.";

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

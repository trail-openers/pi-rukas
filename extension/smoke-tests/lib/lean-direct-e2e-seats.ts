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
import type { LensRunResult } from "../../src/lens-review-types.ts";
import type { DispatchResult } from "../../src/types.ts";

/** The verdict the reviewer seat answers with, and the line the loop's parser reads. */
export const E2E_VERDICT_TEXT = "VERDICT: APPROVED\nNo blocking findings.";

/** The clean six-lens round the shim hands the review step, in the layer's own summary shape. */
export function e2eCleanRound(): unknown {
  const usage = {
    input: 7,
    output: 11,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    turns: 1,
    toolCalls: 0,
    toolErrors: 0,
  };
  const lens = (name: string): LensRunResult =>
    ({
      lens: name,
      ok: true,
      ms: 1,
      startMs: 0,
      findings: [],
      model: "stub",
    }) as unknown as LensRunResult;
  return {
    verdict: "APPROVED",
    totalFindings: 0,
    bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
    lenses:
      ["architecture", "security", "performance", "error-handling", "simplicity", "type-safety"].map(
        lens,
      ),
    findings: [],
    usage,
    reported: [],
    advisory: [],
  };
}

/** The dispatch cost a stubbed child reports: real fields, all accounted for. */
function stubUsage(input: number, output: number): DispatchResult["usage"] {
  return { input, output, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1, toolCalls: 0, toolErrors: 0 };
}

/** What the stub `pi` prints for a reviewer, which the loop's own parser turns into the verdict. */
const REVIEWER_TEXT = E2E_VERDICT_TEXT;

/** One adversarial round's answer, in the dispatch shape the gate reads. */
export function e2eAdversarialAnswer(): DispatchResult {
  return {
    role: "adversarial-developer",
    ok: true,
    text: REVIEWER_TEXT,
    toolUses: [],
    ms: 1,
    exitCode: 0,
    usage: stubUsage(3, 4),
    loopOutcome: "approved",
    adversarialRounds: [{ round: 1, status: "APPROVED", verdictParsed: true }],
  } as unknown as DispatchResult;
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
  } as unknown as DispatchResult;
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

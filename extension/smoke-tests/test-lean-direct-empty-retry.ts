/**
 * smoke-tests/test-lean-direct-empty-retry — a direct child that completed empty is asked once more.
 *
 * pi-ab-bench c56 (fromager): the direct developer returned `ok`, one turn, a thinking block and
 * nothing else — no text, no tool call, no write — and the run fell through to the spec route. The
 * empty turns here go through the real `collapseEvents`, which marks such a reply `thinkingOnly`. An
 * empty completion is a dead dispatch, not a decision that nothing needs changing, so the step
 * dispatches the same brief once more. A child that answered in text or called tools and still
 * changed nothing falls through as before.
 */
import assert from "node:assert";
import { DIRECT_FELL_EMPTY } from "../src/lean-direct-step.ts";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const ENV = { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" };
const step = async (turns: Parameters<typeof runDirectCase>[0]["turns"]) => {
  const ran = await withEnv(ENV, () => runDirectCase({ turns, directFirst: true, maxChildren: 3 }));
  return {
    oc: ran.result.run.steps.find((s) => s.state === "direct")?.outcome,
    prompts: ran.prompts,
  };
};

// (1) An empty completion, then a child that writes: delivered on the second dispatch, same brief.
{
  const { oc, prompts } = await step([{ emptyAnswer: "thinking" }, { writes: SOURCE_WRITE }]);
  assert.equal(oc?.kind, "delivered", `retried and delivered (${String(oc?.kind)})`);
  assert.equal(oc?.dispatches?.length, 2, "one retry");
  assert.equal(prompts[1], prompts[0], "the retry carries the same brief");
  console.log("  ✓ an empty completion is dispatched once more and its work delivered");
}

// (2) Two empty completions: falls through, and the reason names the retry.
{
  const { oc } = await step([{ emptyAnswer: "thinking" }, { emptyAnswer: "thinking" }]);
  assert.equal(oc?.kind, "fell-through");
  assert.equal(oc?.dispatches?.length, 2, "retried once only");
  assert.ok(
    String(oc?.reason).startsWith(DIRECT_FELL_EMPTY) &&
      /empty completion.*retried once/.test(String(oc?.reason)),
    `the reason names the retry (${String(oc?.reason)})`,
  );
  console.log("  ✓ a second empty completion falls through with the retry named");
}

// (3) A child that answered in text and changed nothing is not retried.
{
  const { oc } = await step([{}, { writes: SOURCE_WRITE }]);
  assert.equal(oc?.kind, "fell-through");
  assert.equal(oc?.dispatches?.length, 1, "no retry for an answer that was not empty");
  assert.equal(oc?.reason, DIRECT_FELL_EMPTY);
  console.log("  ✓ an answer that changed nothing falls through without a retry");
}

// (4) A text answer with no tool call ("nothing to change") is a decision, not a dead dispatch.
{
  const { oc } = await step([{ emptyAnswer: "text" }, { writes: SOURCE_WRITE }]);
  assert.equal(oc?.kind, "fell-through");
  assert.equal(oc?.dispatches?.length, 1, "a text answer is not retried");
  console.log("  ✓ a text answer with no tool call falls through without a retry");
}

console.log("✓ test-lean-direct-empty-retry");

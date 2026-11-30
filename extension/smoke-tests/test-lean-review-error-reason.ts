#!/usr/bin/env bun
/**
 * #2745 AC3 — a lean `review` that throws records its `reason` on the step's error
 * outcome, and it is the SAME text the engine composes for the run stamp (the
 * #2667 reporting route wraps that text, so the stamp contains it). Before the fix
 * the step recorded no reason and the composed string reached the run stamp only.
 */

import { runLean } from "../src/lean/engine.ts";
import { errorOutcome } from "../src/lean/error-outcome.ts";
import { loadRun } from "../src/lean/state.ts";
import { HAPPY, makeAssert, scripted, seedUpTo, tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const MESSAGE = "the adversarial gate produced no verdict (infra-failure)";

{
  const out = errorOutcome("review", new Error(MESSAGE));
  assert(
    out.reason === `handler error at review: ${MESSAGE}`,
    `(AC3) the review error outcome carries the run stamp's reason (got ${JSON.stringify(out.reason)})`,
  );
}

{
  const { dir, cleanup } = tempDir();
  try {
    seedUpTo(dir, 27, "review");
    const { handlers } = scripted(HAPPY);
    handlers.review = async () => {
      throw new Error(MESSAGE);
    };
    const result = await runLean({ repoRoot: dir, issue: 27, handlers });
    const step = loadRun(dir, 27)?.steps.find(
      (s) => s.state === "review" && s.outcome?.kind === "error",
    );
    const stamp = result.run.result?.reason;
    assert(
      result.state === "handed-back" &&
        typeof stamp === "string" &&
        step?.outcome?.reason === `handler error at review: ${MESSAGE}` &&
        stamp.includes(step.outcome.reason),
      `(AC3) the recorded review step's reason is the text the run stamp carries (step ${JSON.stringify(step?.outcome?.reason)}, stamp ${JSON.stringify(stamp)})`,
    );
  } finally {
    cleanup();
  }
}

if (failures() > 0) process.exit(1);
console.log("\nall lean review error-reason cases passed");

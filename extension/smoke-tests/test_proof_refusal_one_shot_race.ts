import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { createReaskSpawnStage } from "./lib/adversarial-reask-spawn-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

if (existsSync(new URL("../src/refusal-loop-one-shot.ts", import.meta.url))) {
  const stage = createReaskSpawnStage("proof-refusal-one-shot-race");
  try {
    await withEnv(
      {
        PI_ENSEMBLE_CHILD_TMP: stage.dir,
        PI_ENSEMBLE_REFUSAL_LOOP_TMP: undefined,
        PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
        PI_ENSEMBLE_DISPATCH_CAPS: "1",
        PI_ENSEMBLE_LOOP_DETECTOR: "1",
        PI_ENSEMBLE_REFUSAL_LOOP: "1",
      },
      async () => {
        stage.installStubPi({ hang: false, answer: "VERDICT: APPROVED", refusalLoop: true });
        const result = await spawnVerdictReaskChild({
          transcriptPath: stage.SESSION,
          role: "adversarial-developer",
          cwd: stage.REVIEW_TREE,
          boundMs: 1000,
          prompt: "answer",
        });
        assert(
          result.ok === false && result.reason === "refusal-loop",
          `five refusals were lost when the one-shot child exited: ${JSON.stringify(result)}`,
        );
      },
    );
  } finally {
    stage.dispose();
  }
}


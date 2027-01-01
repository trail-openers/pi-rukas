import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { FIXER_ROLE } from "../src/lean/step-budget.ts";
import { createReaskSpawnStage } from "./lib/adversarial-reask-spawn-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

if (existsSync(new URL("../src/refusal-loop-one-shot.ts", import.meta.url))) {
  const stage = createReaskSpawnStage("proof-refusal-one-shot");
  let adversarialTmp: string | undefined;
  let continuationTmp: string | undefined;
  try {
    await withEnv(
      {
        PI_ENSEMBLE_CHILD_TMP: undefined,
        PI_ENSEMBLE_REFUSAL_LOOP_TMP: undefined,
        PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
        PI_ENSEMBLE_DISPATCH_CAPS: "1",
        PI_ENSEMBLE_LOOP_DETECTOR: "1",
        PI_ENSEMBLE_REFUSAL_LOOP: "1",
      },
      async () => {
        stage.installStubPi({ hang: false, answer: "VERDICT: APPROVED", refusalLoop: true });
        await spawnVerdictReaskChild({
          transcriptPath: stage.SESSION,
          role: "adversarial-developer",
          cwd: stage.REVIEW_TREE,
          boundMs: 1000,
          prompt: "answer",
        });
        adversarialTmp = stage.readRecorded().env.PI_ENSEMBLE_CHILD_TMP;
        stage.clearRecorded();
        await spawnDeveloperContinuationChild({
          transcriptPath: stage.SESSION,
          role: FIXER_ROLE,
          cwd: stage.REVIEW_TREE,
          writeFence: { root: stage.REVIEW_TREE, repo: stage.REVIEW_TREE, scratch: stage.dir },
          boundMs: 1000,
          prompt: "continue",
        });
        continuationTmp = stage.readRecorded().env.PI_ENSEMBLE_CHILD_TMP;
      },
    );
  } finally {
    stage.dispose();
  }
  assert(
    adversarialTmp !== undefined && continuationTmp !== undefined,
    `one-shot children lack a shared refusal-log temp root (adversarial=${String(adversarialTmp)}, continuation=${String(continuationTmp)})`,
  );
}


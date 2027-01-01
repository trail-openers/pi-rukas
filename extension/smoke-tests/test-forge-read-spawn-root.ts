#!/usr/bin/env bun
/** Direct specialist spawn paths preserve the parent session root for forge_read. */

import { mock } from "bun:test";
import type { SpawnOptions } from "../src/pi-event-shapes.ts";
import { BUNDLED_SKILL_DIR, LENS_ROSTER } from "../src/lens-roster.ts";
import { runWithSessionRepoRoot } from "../src/session-repo-root.ts";
import { judgePolicy } from "../src/work-driver-policy.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";
import { withEnv } from "./lib/env-scope.ts";

const spawnCalls: Array<{ spec: DispatchSpec; opts: SpawnOptions }> = [];

mock.module(new URL("../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "forge-read-spawn-root",
  spawnSpecialist: async (spec: DispatchSpec, opts: SpawnOptions): Promise<DispatchResult> => {
    spawnCalls.push({ spec, opts });
    return { role: spec.role, ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 };
  },
}));

const realDeck = await import("../src/dispatch-deck.ts");
mock.module(new URL("../src/dispatch-deck.ts", import.meta.url).href, () => ({
  ...realDeck,
  startEntry: () => {},
  updateEntry: () => {},
  clearEntry: () => {},
  startBatchEntry: () => {},
  updateBatchProgress: () => {},
  clearBatchEntry: () => {},
}));

const session = "/parent/session";
const scratch = "/tmp/forge-read-spawn-root-scratch";

await check("the lens child forwards the parent session root", async () => {
  spawnCalls.length = 0;
  const { runLensChild } = await import("../src/lens-review-child.ts");
  const lens = LENS_ROSTER.find((entry) => entry.error === undefined);
  assert(lens !== undefined, "a bundled lens is available");
  await runLensChild({
    lens,
    runId: "lens-root",
    skillsDir: BUNDLED_SKILL_DIR,
    context: "",
    roster: LENS_ROSTER,
    opts: {
      diff: "diff --git a/a.ts b/a.ts\n+hello",
      cwd: scratch,
      sessionRepoRoot: session,
    },
    bumpBatch: () => {},
  });
  assert(
    spawnCalls[0]?.opts.sessionRepoRoot === session,
    `the lens spawn received ${String(spawnCalls[0]?.opts.sessionRepoRoot)}`,
  );
});

await check("the lens review wrapper forwards the parent session root", async () => {
  const seen: Array<string | undefined> = [];
  const { runLensReview } = await import("../src/lens-review.ts");
  await withEnv({ PI_ENSEMBLE_SKILLS_DIR: BUNDLED_SKILL_DIR }, () =>
    runLensReview({
      cwd: scratch,
      diff: "diff --git a/a.ts b/a.ts\n+hello",
      sessionRepoRoot: session,
      lensChildFn: async (child) => {
        seen.push(child.opts.sessionRepoRoot);
        return {
          lens: child.lens.name,
          ok: true,
          ms: 1,
          startMs: Date.now(),
          findings: [],
          attempts: 1,
          blocked: false,
          summary: "ok",
        };
      },
    }),
  );
  assert(seen.length > 0, "the wrapper reached lens children");
  assert(
    seen.every((root) => root === session),
    `the wrapper dropped the session root (${JSON.stringify(seen)})`,
  );
});

await check("the adversarial phase forwards the parent session root", async () => {
  spawnCalls.length = 0;
  const { makeRunPhase } = await import("../src/adversarial-phase.ts");
  const phase = makeRunPhase({
    runId: "adversarial-root",
    signal: new AbortController().signal,
    orchestratorJobId: "job-root",
    sessionRepoRoot: session,
  });
  await phase("adversarial-developer", "root", "review", scratch);
  assert(
    spawnCalls[0]?.opts.sessionRepoRoot === session,
    `the adversarial spawn received ${String(spawnCalls[0]?.opts.sessionRepoRoot)}`,
  );
});

await check("driver dispatch inherits the parent session root", async () => {
  spawnCalls.length = 0;
  const { dispatchCore } = await import("../src/dispatch.ts");
  await runWithSessionRepoRoot(session, () =>
    dispatchCore(
      { sendUserMessage: () => {} },
      { role: "explore", prompt: "read", cwd: scratch },
      {},
    ),
  );
  assert(
    spawnCalls[0]?.opts.sessionRepoRoot === session,
    `the driver spawn received ${String(spawnCalls[0]?.opts.sessionRepoRoot)}`,
  );
});

await check("the policy judge uses the parent session root, not its review cwd", async () => {
  spawnCalls.length = 0;
  const judge = judgePolicy(scratch, { sessionRepoRoot: session });
  await judge("policy question");
  assert(
    spawnCalls[0]?.opts.sessionRepoRoot === session,
    `the policy judge received ${String(spawnCalls[0]?.opts.sessionRepoRoot)}`,
  );
});

await forgeExitCode("direct specialist spawns preserve the parent session root");

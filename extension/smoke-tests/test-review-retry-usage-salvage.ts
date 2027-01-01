#!/usr/bin/env bun
import assert from "node:assert/strict";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { collapseDispatch, createDispatchSegments } from "../src/spawn-segments.ts";
import { withEnv } from "./lib/env-scope.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { REGRESSION_CHECK, direct } from "./lib/lean-direct-proof-fixture.ts";
import { BOUND, FINDING } from "./lib/lean-proof-seat-shared.ts";
import { type DispatchSpec, cleanupRoots, result } from "./lib/lean-review-fixtures.ts";

try {
  const dispatch = async (spec: DispatchSpec) => {
    const segments = createDispatchSegments(true);
    const first = {
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: FINDING }],
        usage: { input: 100 },
      },
    } as PiJsonEvent;
    const replay = {
      type: "message_end",
      message: {
        ...first.message,
        usage: { input: 200 },
      },
    } as PiJsonEvent;
    segments.observe(first);
    segments.observe({
      type: "agent_end",
      willRetry: true,
      messages: [first.message],
    } as PiJsonEvent);
    segments.observe(replay);
    const collapsed = collapseDispatch(segments, replay, "developer", 0, 0, "");
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({ ...collapsed, role: "developer", boundedPartial: BOUND });
  };
  const r = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_LAND: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_CERTIFY: undefined,
      PI_ENSEMBLE_TOKEN_BUDGET_DEVELOPER: undefined,
    },
    () => direct(dispatch),
  );
  assert.equal(
    r.outcome?.findings,
    1,
    "a retried assistant turn with new usage is still one finding",
  );
  assert.equal(
    r.outcome?.directSalvage?.length,
    1,
    "the retry replay does not duplicate salvage rows",
  );
} finally {
  cleanupRoots();
}

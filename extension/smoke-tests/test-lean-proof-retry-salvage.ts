#!/usr/bin/env bun
import assert from "node:assert/strict";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { collapseDispatch, createDispatchSegments } from "../src/spawn-segments.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { REGRESSION_CHECK, direct } from "./lib/lean-direct-proof-fixture.ts";
import { BOUND } from "./lib/lean-proof-seat-shared.ts";
import { type DispatchSpec, cleanupRoots, result } from "./lib/lean-review-fixtures.ts";

try {
  const dispatch = async (spec: DispatchSpec) => {
    const segments = createDispatchSegments(true);
    const claims = ["zero", "one", "two", "three"];
    const assistants = claims.map((claim) => {
      const event = {
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: `FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | claim ${claim}`,
            },
          ],
        },
      } as PiJsonEvent;
      // Pi replays each assistant turn when a request is retried. Each replay
      // is the same filing, not another finding that can consume the verdict cap.
      segments.observe(event);
      // JSONL parsing produces a new object for the replayed turn.
      segments.observe(JSON.parse(JSON.stringify(event)) as PiJsonEvent);
      return event;
    });
    const agentEnd = {
      type: "agent_end",
      messages: assistants.map((event) => event.message),
    } as PiJsonEvent;
    segments.observe(agentEnd);
    const collapsed = collapseDispatch(segments, assistants.at(-1) ?? null, "developer", 0, 0, "");
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({ ...collapsed, role: "developer", boundedPartial: BOUND });
  };
  const r = await direct(dispatch);
  assert.deepEqual(
    {
      findings: r.outcome?.findings,
      thirdDisclosed: (r.outcome?.reason ?? "").includes("claim three"),
    },
    { findings: 4, thirdDisclosed: true },
    "retry duplicates must not inflate the count or push a distinct finding out of the verdict disclosure",
  );
  assert.equal(
    r.outcome?.findings,
    4,
    "a retried assistant turn must not be counted as another filed finding",
  );
  assert.equal(
    (r.outcome?.directSalvage ?? []).length,
    4,
    "the salvage must contain one row per distinct finding",
  );
} finally {
  cleanupRoots();
}

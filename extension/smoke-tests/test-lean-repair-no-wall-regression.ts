#!/usr/bin/env bun
import assert from "node:assert/strict";
import { fixRoundOutOfTime } from "../src/lean-direct-repair-room.ts";

const MIN = 60_000;
const ctx = { run: { deadlineMs: 1 + 19 * MIN }, now: () => 1 } as never;

// #3430 kept routing unchanged when a gate recorded no wall. The expected fix-round child
// consumes the remaining room here, but that must not turn the no-wall case into a new refusal.
assert.deepEqual(
  [fixRoundOutOfTime(ctx, {}, 10 * MIN), fixRoundOutOfTime(ctx, { fast: 0 }, 10 * MIN)],
  [undefined, undefined],
);

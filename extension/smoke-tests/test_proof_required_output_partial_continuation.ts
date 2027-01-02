#!/usr/bin/env bun
import assert from "node:assert/strict";
import { finalizeRequiredOutputs } from "../src/required-outputs.ts";
import type { DispatchResult } from "../src/types.ts";

const original: DispatchResult = {
  role: "developer",
  ok: true,
  text: "Task complete\n\n## Gate table\npassed",
  toolUses: [],
  ms: 1,
  exitCode: 0,
};

const finalized = await finalizeRequiredOutputs(["Gate table", "Mutant table"], original, {
  reask: async () => ({
    ok: true,
    // The continuation supplies only one section and omits the other. The
    // original report's completion line must not hide that incomplete reply.
    text: "## Mutant table\nnone",
    stopReason: "stop",
  }),
});

assert.equal(
  finalized.ok,
  false,
  "a partial continuation must not inherit the original report's completion marker",
);
assert.notEqual(finalized.requiredOutputCheck?.status, "complete");

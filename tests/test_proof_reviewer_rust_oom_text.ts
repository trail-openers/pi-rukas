import assert from "node:assert/strict";

const failures = await import("../extension/src/reviewer-resource-failures.ts").catch(() => {
  assert.fail("resource exhaustion classifier is unavailable");
});
const { resourceExhaustionFromText } = failures;

assert.deepEqual(
  resourceExhaustionFromText("error: memory allocation of 1048576 bytes failed"),
  { temp: false, memory: true },
  "Rust's allocator failure is evidence of memory exhaustion",
);

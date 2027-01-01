import assert from "node:assert/strict";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { BOUND, FINDING, seat } from "./lib/lean-proof-seat-shared.ts";

try {
  const reply = `${FINDING}\n${"ordinary prose ".repeat(4_000)}`;
  const { r } = await seat(reply, BOUND);
  assert.equal(
    r.outcome?.kind,
    "error",
    "a non-budget bound must retain the existing bounded-tail verdict behavior",
  );
  assert.equal(r.outcome?.findings, 0);
  console.log("✓ non-budget tail verdict preserved");
} finally {
  cleanupRoots();
}

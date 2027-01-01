import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const config = readFileSync(new URL("../tsconfig.smoke-tests.json", import.meta.url), "utf8");
assert(
  config.includes('"smoke-tests/test-lean-direct-proof-review.ts"'),
  "AC3: test-lean-direct-proof-review.ts imports the repaired e2e review library but is not registered in the smoke typecheck",
);

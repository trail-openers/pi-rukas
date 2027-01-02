import assert from "node:assert/strict";
import { formatSingleReport } from "../extension/src/async-jobs-report.ts";
import type { DispatchResult } from "../extension/src/types.ts";

const result: DispatchResult = {
  role: "code-review-specialist",
  ok: false,
  text: "build failed",
  toolUses: [],
  ms: 1,
  exitCode: 1,
  resourceExhaustion: { temp: true, memory: false },
};
const report = formatSingleReport("job-1", "code-review-specialist", result);
assert.match(
  report,
  /1 review had a command fail because of insufficient temp-directory space or memory/,
  "a single reviewer result must disclose its resource-exhausted review",
);

import assert from "node:assert/strict";
import { formatBatchReport } from "../extension/src/async-jobs-batch-report.ts";
import type { DispatchResult } from "../extension/src/types.ts";

const result: DispatchResult = {
  role: "code-review-specialist",
  ok: false,
  text: "build failed",
  toolUses: [],
  ms: 1,
  exitCode: 1,
  resourceExhaustion: { temp: true, memory: false },
  resourceExhaustedReviews: 1,
};
const report = formatBatchReport({
  batchLabel: "reviewers",
  batchId: "batch-1",
  startedAt: Date.now(),
  members: [{ jobId: "job-1", label: "SECURITY", result }],
});
assert.match(
  report,
  /1 review had a command fail because of insufficient temp-directory space or memory/,
  "a batch round report must disclose reviewer resource exhaustion",
);

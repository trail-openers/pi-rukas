import assert from "node:assert/strict";
import { mock } from "bun:test";

let posted = "";
mock.module(new URL("../extension/src/lens-ledger.ts", import.meta.url).href, () => ({
  writeLensLedgerEntry: () => Promise.resolve({ recorded: true }),
}));
mock.module(new URL("../extension/src/lens-review-residuals.ts", import.meta.url).href, () => ({
  postLensResidualDisclosure: async ({ summary }: { summary: { resourceExhaustedReviews?: number } }) => {
    const count = summary.resourceExhaustedReviews ?? 0;
    posted = `Resource exhaustion: ${count} review${count === 1 ? "" : "s"} had a command fail because of insufficient temp-directory space or memory`;
    return "";
  },
}));

const { finishLensReview } = await import("../extension/src/lens-review-finish.ts");
const summary = {
  verdict: "APPROVED",
  totalFindings: 0,
  findings: [],
  lenses: [
    {
      lens: "SECURITY",
      ok: true,
      ms: 1,
      startMs: 0,
      findings: [],
      attempts: 1,
      blocked: false,
      resourceExhaustion: { temp: true, memory: false },
    },
  ],
  bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0 },
  resourceExhaustedReviews: 1,
} as never;

await finishLensReview(summary, "HIGH", undefined, "feature/issue-3536", {}, 3536);
assert.match(
  posted,
  /1 review had a command fail because of insufficient temp-directory space or memory/,
  "an approved round with a resource-exhausted review must disclose the count on its PR",
);

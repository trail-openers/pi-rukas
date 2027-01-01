import assert from "node:assert/strict";
import { issueText as joinIssueText, overflowComment, overflowMarker } from "../src/forge-overflow.ts";
import { planFiledBodies } from "../src/plan-body-budget.ts";
import { PI_SPEC_OMISSION_PREFIX } from "../src/plan-pi-spec.ts";
import { parsePiSpec } from "../src/lean/spec.ts";
import type { CatchUpForge } from "../scripts/catch-up-pi-spec.ts";
import type { NormalizedIssue } from "../src/forge-types.ts";
import { draftBody } from "./lib/plan-pi-spec-fixture.ts";

const criteria = Array.from({ length: 6 }, (_, i) => `criterion ${i + 1} ${"x".repeat(80)}`);
const original = `${draftBody(criteria)}\n\n${"z".repeat(5000)}\n\n${PI_SPEC_OMISSION_PREFIX} old omission`;
const filed = planFiledBodies(original, overflowMarker());
assert.ok(filed.body !== undefined && filed.overflow !== undefined, "fixture must be compacted");
const current: NormalizedIssue = {
  number: 1,
  title: "issue",
  body: filed.body,
  state: "OPEN",
  url: "https://forge.invalid/issues/1",
  author: "operator",
  labels: [],
  createdAt: undefined,
  updatedAt: undefined,
};
let overflow = overflowComment(filed.overflow);
const forge: CatchUpForge = {
  issueListAll: async () => [{ ...current, body: "" }],
  issueView: async () => current,
  issueText: async () => joinIssueText(current.body, [overflow]),
  issueComments: async () => [
    { id: 61, body: overflow, url: undefined, createdAt: undefined, author: "operator" },
  ],
  issueCommentEdit: async (_number, _id, body) => {
    overflow = body;
    return body;
  },
  issueEdit: async (_number, body) => {
    current.body = body;
    return current;
  },
};
const { runCatchUp } = await import("../scripts/catch-up-pi-spec.ts").catch((error: unknown) => {
  assert.fail(`the catch-up command must be available: ${String(error)}`);
});
const report = await runCatchUp(forge, true);
assert.equal(report.code, 0, "the compacted catch-up must complete");
const parsed = parsePiSpec(joinIssueText(current.body, [overflow]));
assert.ok(parsed.ok, `written ticket must have a readable spec: ${parsed.ok ? "" : parsed.reason}`);
assert.deepEqual(
  parsed.spec.criteria.map((criterion) => criterion.text),
  criteria,
  "catch-up must retain criteria that lived only in the overflow comment",
);

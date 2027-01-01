import assert from "node:assert/strict";
import { issueText as joinIssueText, overflowComment, overflowMarker } from "../src/forge-overflow.ts";
import { mapGhComment } from "../src/forge-mapping.ts";
import type { NormalizedIssue } from "../src/forge-types.ts";
import { PI_SPEC_OMISSION_PREFIX } from "../src/plan-pi-spec.ts";
import type { CatchUpForge } from "../scripts/catch-up-pi-spec.ts";
import { draftBody } from "./lib/plan-pi-spec-fixture.ts";

const description = [
  draftBody(["new behaviour"]),
  "",
  `${PI_SPEC_OMISSION_PREFIX} old omission`,
  "",
  `_[pi-rukas: the full spec is the issue's first comment, marked \`${overflowMarker()}\`]_`,
].join("\n");
const current: NormalizedIssue = {
  number: 1,
  title: "issue",
  body: description,
  state: "OPEN",
  url: "https://github.com/owner/repo/issues/1",
  author: "operator",
  labels: [],
  createdAt: undefined,
  updatedAt: undefined,
};
let overflow = overflowComment("overflow payload");
let commentEdits = 0;
const forge: CatchUpForge = {
  issueListAll: async () => [{ ...current, body: "" }],
  issueView: async () => current,
  issueText: async () => joinIssueText(current.body, [overflow]),
  // gh issue view --json comments carries GraphQL string IDs. Use the same
  // mapper as the real GitHub adapter rather than a numeric test fixture.
  issueComments: async () => [
    mapGhComment({
      id: "IC_kwDO_example",
      body: overflow,
      html_url: "https://github.com/owner/repo/issues/1#issuecomment-61",
      author: { login: "operator" },
    }),
  ],
  issueCommentEdit: async (_number, _id, body) => {
    commentEdits++;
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
assert.equal(report.code, 0, `catch-up must edit a GitHub overflow comment: ${report.lines.join(" ")}`);
assert.equal(commentEdits, 1);

#!/usr/bin/env bun
import assert from "node:assert/strict";
import { issueText as joinIssueText, overflowMarker } from "../src/forge-overflow.ts";
import type { NormalizedIssue } from "../src/forge-types.ts";
import { PI_SPEC_OMISSION_PREFIX } from "../src/plan-pi-spec.ts";
import { draftBody } from "./lib/plan-pi-spec-fixture.ts";

const scriptPath = "../scripts/catch-up-pi-spec.ts";
const mod = await import(scriptPath).catch(() => undefined);
assert.ok(mod !== undefined, "the catch-up command must exist");
const { runCatchUp } = mod;

const criterion = "x".repeat(490);
const description = [
  draftBody([criterion]),
  "",
  `${PI_SPEC_OMISSION_PREFIX} old omission`,
  "",
  `_[pi-rukas: the full spec is the issue's first comment, marked \`${overflowMarker()}\`]_`,
].join("\n") + "\n\n" + "z".repeat(5000);
const current: NormalizedIssue = {
  number: 6,
  title: "issue 6",
  body: description,
  state: "OPEN",
  url: "https://forge.invalid/issues/6",
  author: undefined,
  labels: [],
  createdAt: undefined,
  updatedAt: undefined,
};
let overflow = `${overflowMarker()}\n\nthe overflow payload`;
let commentEdits = 0;
const forge = {
  issueListAll: async () => [{ ...current, body: "" }],
  issueView: async () => current,
  issueText: async () => joinIssueText(current.body, [overflow]),
  issueComments: async () => [
    {
      id: 61,
      body: overflow,
      url: undefined,
      createdAt: undefined,
      author: undefined,
    },
  ],
  issueCommentEdit: async (_number: number, _id: number, body: string) => {
    commentEdits++;
    overflow = body;
    return body;
  },
  issueEdit: async (_number: number, body: string) => {
    current.body = body;
    return current;
  },
};

await runCatchUp(forge as never, true);
assert.equal(
  commentEdits,
  0,
  "an unattributed issue and comment must not authorize editing the overflow comment",
);

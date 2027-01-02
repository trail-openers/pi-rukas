#!/usr/bin/env bun
import assert from "node:assert/strict";
import { leanResultDocument } from "../src/headless/work-lean-result.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { createRun } from "../src/lean/state.ts";
import { HEAD, stepWith } from "./lib/lean-result-fixture.ts";

const steps = [
  stepWith("direct", {
    kind: "delivered",
    directHead: HEAD,
    directVerify: { verdict: "green", verifiedHead: HEAD, reason: "direct gate green" },
  }),
  stepWith("publish", {
    kind: "ok",
    prUrl: "https://example.test/pull/7",
    publishedHead: HEAD,
    draft: true,
  }),
  stepWith("review", { kind: "done", reason: "review clean" }),
];
const run = {
  ...createRun({ issue: 7, version: "test", models: {}, baseSha: HEAD, branch: "lean/issue-7" }),
  state: "handed-back" as const,
  steps,
};
let comment = "";
const outcome = await handbackOutcome(
  { repoRoot: "/nonexistent", issue: 7, run, steps } as unknown as HandlerCtx,
  async (_root, _issue, body) => {
    comment = body;
  },
  async () => HEAD,
);
const withHandback = [...steps, stepWith("handback", outcome)];
const document = leanResultDocument({ ...run, steps: withHandback }, 10).doc;
const issue = (document.issues as Record<string, unknown>[])[0];
const gates = issue?.gates as Record<string, unknown>;
const handback = gates?.handback as Record<string, unknown>;
assert.deepEqual(
  {
    shippedVerified: outcome.shippedVerified,
    commentSaysVerified: comment.includes("(verified)"),
    gateVerified: handback?.verified,
  },
  { shippedVerified: false, commentSaysVerified: false, gateVerified: false },
  "a direct-green telemetry head must remain unverified on the comment and gates.handback",
);
console.log("✓ direct green remains unverified");

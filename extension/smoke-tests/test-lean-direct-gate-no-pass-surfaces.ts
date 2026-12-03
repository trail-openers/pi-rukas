#!/usr/bin/env bun
/**
 * A stored direct green whose roster passed no test at head is no green on any surface (Refs #2676).
 *
 * A record written before the gate learned the rule (`test-lean-direct-gate-no-pass.ts`) can still say
 * `green` over 32 of 32 failing tests. The PR body, the review's acceptance comment and the handback read
 * the direct gate through one certification; none of them may call such a head the direct gate's green,
 * and none may call it verified. A roster with one passing test reads as it did.
 */
import { rmSync } from "node:fs";
import { certification, directGreenAt } from "../src/lean-certified-head.ts";
import { buildDirectVerify } from "../src/lean-direct-fields.ts";
import { proofReviewPrompt } from "../src/lean-direct-proof-review-prompt.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { acceptanceComment } from "../src/lean/review-acceptance.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import type { Step } from "../src/lean/state.ts";
import { ROOTS, defaultSpec, runPublish } from "./lib/lean-publish-fixture.ts";
import { logFor } from "./lib/lean-publish-log.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const spec = defaultSpec();
// A stored roster caps `failed` at 200 names: above it only a recorded pass count can show a pass.
for (const [what, total, failed, passed, says, issue] of [
  ["32 of 32 red", 32, 32, undefined, false, 2680],
  ["31 of 32 red", 32, 31, undefined, true, 2681],
  ["250 red, 200 named, no pass count", 250, 200, undefined, false, 2682],
  ["200 red named, 50 passed counted", 250, 200, 50, true, 2683],
  ["200 red named, 0 passed counted", 250, 200, 0, false, 2684],
] as const) {
  const directVerify = {
    verdict: "green" as const,
    reason: "the legs' words",
    roster: {
      total,
      failed,
      baseVersionRed: 0,
      editedFiles: [],
      ...(passed === undefined ? {} : { passed }),
    },
  };
  const r = await runPublish({ issue, spec, noPush: true, directVerify });
  const steps: Step[] = [
    ...logFor(issue, { directVerify }, r.head),
    {
      key: `${String(issue)}:publish:0`,
      state: "publish",
      startedAt: 3,
      outcome: { kind: "ok", publishedHead: r.head },
    },
  ];
  const gate = certification(steps, r.head);
  const brief = proofReviewPrompt({
    issue,
    issueBody: "",
    run: {},
    base: r.head,
    head: r.head,
    directVerify: buildDirectVerify({ ...directVerify, verifiedHead: r.head }),
    testRunner: undefined,
  });
  assert(
    brief.includes(`Verdict: **${says ? "green" : "unknown"}**`),
    `(${what}) the proof reviewer is told the gate's verdict as the rule reads it`,
  );
  assert(
    "head" in gate === says,
    `(${what}) the direct gate ${says ? "certifies" : "does not certify"} the head`,
  );
  const comment = acceptanceComment(steps, renderPiSpec(spec), r.head);
  let posted = "";
  steps.push({
    key: `${String(issue)}:review:0`,
    state: "review",
    startedAt: 4,
    outcome: { kind: "done", reason: "clean" },
  });
  await handbackOutcome(
    { repoRoot: r.repoRoot, issue, steps, run: { steps }, now: () => 9 } as unknown as HandlerCtx,
    async (_root, _issue, body) => {
      posted = body;
    },
    async () => ({ shipped: false }),
    async () => r.head,
  );
  assert(r.forge.prCreateCalls[0]?.draft === true, `(${what}) the PR is a draft`);
  for (const [name, text] of Object.entries({ body: r.body, comment, handback: posted }))
    assert(
      text !== "" &&
        text.includes(directGreenAt(r.head)) === says &&
        !text.includes("Verified head: `") &&
        !text.includes("certified head"),
      `(${what}) the ${name} ${says ? "says direct gate green" : "claims no green"} and no verified head (${text.slice(0, 400)})`,
    );
}

for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
process.exit(exit);

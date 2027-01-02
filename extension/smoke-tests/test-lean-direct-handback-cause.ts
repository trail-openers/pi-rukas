#!/usr/bin/env bun
/** The handback of a direct step that kept nothing says its reason first and its fold cause after it. */
import { DIRECT_REVIEW_SKIP_ENV } from "../src/lean-direct-proof-review-switch.ts";
import { handbackBody, neededFromLog } from "../src/lean/handback.ts";
import type { Step } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

{
  const fell = (reason?: string, cause?: Record<string, unknown>) =>
    [
      { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
      {
        key: "7:direct:0",
        state: "direct",
        startedAt: 2,
        outcome: {
          kind: "fell-through",
          ...(reason === undefined ? {} : { reason }),
          ...(cause === undefined ? {} : { directFellCause: cause }),
        },
      },
    ] as unknown as Step[];
  const EMPTY_CAUSE = { arm: "kept-nothing", nonTestFilesChanged: 0 };
  const reason = "the direct attempt kept no source change";
  const reasonOnly = neededFromLog(fell(reason));
  assert(reasonOnly === reason, `(reason only) the reason stands alone (${JSON.stringify(reasonOnly)})`);
  const causeOnly = neededFromLog(fell(undefined, EMPTY_CAUSE));
  assert(
    causeOnly === "the fold kept no files and reverted none",
    `(cause only) the fold cause stands alone (${JSON.stringify(causeOnly)})`,
  );
  const both = neededFromLog(fell(reason, EMPTY_CAUSE));
  const expected = `${reason}; the fold kept no files and reverted none`;
  assert(
    both === expected,
    `(both) the reason leads and the cause is appended (${JSON.stringify(both)})`,
  );
  const posted = handbackBody(7, { needed: both, branch: "lean/issue-7", pr: { kind: "none" } });
  assert(
    posted.includes(expected) && !posted.includes("the run ended without recording why"),
    `(both) the POSTED comment carries reason-then-cause (${posted.slice(0, 260).replace(/\n/g, " | ")})`,
  );
}

// A skipped arm never hides the later CI or infrastructure cause from the hand-back.
{
  const head = "a".repeat(40);
  const arm = { name: DIRECT_REVIEW_SKIP_ENV, value: "1" } as const;
  const direct: Step = {
    key: "7:direct:0",
    state: "direct",
    startedAt: 1,
    outcome: { kind: "delivered", directHead: head },
  };
  const review: Step = {
    key: "7:review:0",
    state: "review",
    startedAt: 2,
    outcome: { kind: "done", directReviewSwitchedOff: arm },
  };
  const red: Step = {
    key: "7:ci:0",
    state: "ci",
    startedAt: 3,
    outcome: { kind: "red", reason: "required check failed" },
  };
  const redText = neededFromLog([direct, review, red]);
  assert(
    redText.includes("required check failed") && redText.includes(DIRECT_REVIEW_SKIP_ENV),
    `(skip + CI) both causes survive (${redText})`,
  );
  const errored: Step = {
    ...review,
    outcome: { kind: "error", message: "forge unavailable", directReviewSwitchedOff: arm },
  };
  const errorText = neededFromLog([direct, errored]);
  assert(
    errorText.includes("forge unavailable") && errorText.includes(DIRECT_REVIEW_SKIP_ENV),
    `(skip + error) both causes survive (${errorText})`,
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-handback-cause");

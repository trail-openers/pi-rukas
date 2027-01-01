import assert from "node:assert/strict";
import { failureCauseReason, failureCauseReasonForClass } from "../src/work-driver-failure-reason.ts";
import { REFUSAL_LOOP_COMMAND_MAX } from "../src/refusal-loop-detector.ts";

const command = "gh pr merge 5 --squash";
const evidence = { tool: "bash", count: 5, fingerprint: "fp", command, kind: "refusal" as const };
const tail = {
  kind: "dispatch-failed",
  killCause: "refusal-loop",
  errorTail: "child narrative must not win",
  loopEvidence: evidence,
} as const;
const reason = failureCauseReason(tail);
assert(
  reason.includes(command),
  `the refusal-loop operator reason dropped the repeated command: ${reason}`,
);
assert(!reason.includes("child narrative"), "the operator reason ignores the child narrative");
assert.equal(
  failureCauseReasonForClass(tail, { cause: "self-killed:refusal-loop" }),
  reason,
  "the pre-classified renderer must preserve the repeated command",
);
const fromEvidence = failureCauseReason({
  ...tail,
  loopEvidence: { ...evidence, command },
});
assert(
  fromEvidence.includes(command) && !fromEvidence.includes("child narrative"),
  "the operator reason prefers parent-owned refusal evidence over the child narrative",
);

const withoutEvidence = failureCauseReason({ ...tail, loopEvidence: undefined });
assert(!withoutEvidence.includes("child narrative"), "missing evidence never falls back to child prose");

const longCommand = "x".repeat(300);
const clipped = failureCauseReason({
  ...tail,
  loopEvidence: { ...evidence, command: longCommand },
});
assert(!clipped.includes(longCommand), "the repeated command is clipped");
assert(
  clipped.includes("x".repeat(REFUSAL_LOOP_COMMAND_MAX - 1)),
  "the clipped command retains the report budget",
);

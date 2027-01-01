import assert from "node:assert/strict";
import { failureCauseReason, failureCauseReasonForClass } from "../src/work-driver-failure-reason.ts";

const command = "gh pr merge 5 --squash";
const tail = {
  kind: "dispatch-failed",
  killCause: "refusal-loop",
  errorTail: command,
} as const;
const reason = failureCauseReason(tail);
assert(
  reason.includes(command),
  `the refusal-loop operator reason dropped the repeated command: ${reason}`,
);
assert.equal(
  failureCauseReasonForClass(tail, { cause: "self-killed:refusal-loop" }),
  reason,
  "the pre-classified renderer must preserve the repeated command",
);

const longCommand = "x".repeat(300);
const clipped = failureCauseReason({ ...tail, errorTail: longCommand });
assert(!clipped.includes(longCommand), "the repeated command is clipped");
assert(clipped.includes("x".repeat(240)), "the clipped command retains the reason budget");

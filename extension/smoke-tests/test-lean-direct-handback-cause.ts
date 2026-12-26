#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-handback-cause — #3058: the handback of a direct step that kept nothing
 * says the step's reason first and the fold's own cause after it, neither replacing the other.
 */
import { handbackBody, neededFromLog } from "../src/lean/handback.ts";
import type { Step } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

// The readers compose the step reason FIRST and the cause appended — rows for reason
// only, cause only, and both. Neither replaces the other.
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
  const reasonOnly = neededFromLog(fell("the direct attempt kept no source change"));
  assert(
    reasonOnly === "the direct attempt kept no source change",
    `(reason only) with no cause the reason stands alone (${JSON.stringify(reasonOnly)})`,
  );
  const causeOnly = neededFromLog(fell(undefined, EMPTY_CAUSE));
  assert(
    causeOnly === "the fold kept no files and reverted none",
    `(cause only) with no reason the cause stands alone (${JSON.stringify(causeOnly)})`,
  );
  const both = neededFromLog(fell("the direct attempt kept no source change", EMPTY_CAUSE));
  assert(
    both === "the direct attempt kept no source change; the fold kept no files and reverted none",
    `(both) the reason leads and the cause is appended, never replacing it (${JSON.stringify(both)})`,
  );
  const posted = handbackBody(7, { needed: both, branch: "lean/issue-7" });
  assert(
    posted.includes(
      "the direct attempt kept no source change; the fold kept no files and reverted none",
    ) && !posted.includes("the run ended without recording why"),
    `(both) the POSTED comment carries reason-then-cause, and never the fallback (${posted.slice(0, 260).replace(/\n/g, " | ")})`,
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-handback-cause");

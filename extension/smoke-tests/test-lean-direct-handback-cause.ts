#!/usr/bin/env bun
/** The handback of a direct step that kept nothing says its reason first and its fold cause after it. */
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

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-handback-cause");

#!/usr/bin/env bun
/** Reviewer temp/memory budget and resource-failure disclosure tests (#3536). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type HostResources,
  REVIEWER_BUILD_BYTES,
  __setHostBudget,
  budgetFor,
} from "../src/host-resources.ts";
import {
  ReviewerSlotError,
  reviewerSlotResult,
  withHostReviewerSlot,
} from "../src/lens-model-slots.ts";
import { withLensReviewSlot } from "../src/lens-review-dispatch.ts";
import { formatSingleReport } from "../src/async-jobs-report.ts";
import { createUsageTally } from "../src/adversarial-usage.ts";
import { runPhaseWithInfraRetry } from "../src/adversarial-retry.ts";
import { reviewDelivered, ticketReviewDisclosure } from "../src/lean-ticket-review.ts";
import type { TicketReviewRecord } from "../src/lean-direct-fields.ts";
import { publishBody } from "../src/lean/publish-body.ts";
import { normalExitSummary } from "../src/lens-review-summary.ts";
import { renderSummary } from "../src/lens-review-render.ts";
import type { LensRunResult } from "../src/lens-review-types.ts";
import type { PiJsonEvent, PiMessage } from "../src/pi-event-shapes.ts";
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { collapseDispatch, createDispatchSegments } from "../src/spawn-segments.ts";
import {
  createResourceExhaustionTracker,
  resourceExhaustionFromEvent,
  resourceExhaustionFromMessage,
  resourceExhaustionFromProcess,
  resourceExhaustionSentence,
} from "../src/reviewer-resource-failures.ts";
import { readTempResources, tempFilesystem } from "../src/temp-resources.ts";
import type { DispatchResult } from "../src/types.ts";

const GIB = 1024 ** 3;
const base: HostResources = {
  cpus: 16,
  cpuSource: "os",
  memoryBytes: 16 * GIB,
  memorySource: "os",
  cgroup: "none",
};

// AC1: temp capacity is an independent upper bound, while ample temp space
// leaves the pre-existing budget untouched.
const unlimitedTemp = budgetFor(base);
const lowTemp = budgetFor(base, {
  freeBytes: REVIEWER_BUILD_BYTES,
  totalBytes: 16 * GIB,
  filesystem: "other",
});
const ampleTemp = budgetFor(base, {
  freeBytes: 64 * GIB,
  totalBytes: 64 * GIB,
  filesystem: "other",
});
assert(lowTemp.lensSlots < unlimitedTemp.lensSlots, "low temp free space lowers reviewer slots");
assert.equal(ampleTemp.lensSlots, unlimitedTemp.lensSlots, "ample temp space preserves the budget");
const zeroTemp = budgetFor(base, {
  freeBytes: 0,
  totalBytes: 16 * GIB,
  filesystem: "other",
});
assert.equal(zeroTemp.lensSlots, 0, "no free temp space admits no reviewer");
const zeroMemory = budgetFor({ ...base, memoryBytes: 0 });
assert.equal(zeroMemory.lensSlots, 0, "no reviewer memory admits no reviewer");
const previousLensConcurrency = process.env.PI_ENSEMBLE_LENS_CONCURRENCY;
delete process.env.PI_ENSEMBLE_LENS_CONCURRENCY;
try {
  __setHostBudget(zeroTemp);
  let ran = false;
  await assert.rejects(
    withHostReviewerSlot(async () => {
      ran = true;
    }),
    (err) => err instanceof ReviewerSlotError && err.reason === "capacity",
  );
  assert.equal(ran, false, "zero capacity does not invoke a reviewer");
  const admission = reviewerSlotResult(
    "code-review-specialist",
    new ReviewerSlotError("capacity", "no reviewer capacity"),
  );
  assert.equal(
    admission.resourceExhaustion,
    undefined,
    "an admission refusal is not a failed reviewer command",
  );
  const blocked = await withLensReviewSlot(
    { name: "SECURITY", skill: "code-review-security" },
    async () => {
      throw new Error("the lens must not run without admission capacity");
    },
  );
  assert.equal(
    blocked.resourceExhaustion,
    undefined,
    "a blocked lens admission is not command exhaustion",
  );
} finally {
  __setHostBudget();
  if (previousLensConcurrency === undefined)
    Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LENS_CONCURRENCY");
  else process.env.PI_ENSEMBLE_LENS_CONCURRENCY = previousLensConcurrency;
}

// AC2: tmpfs pages already in use are charged against RAM, not its total
// capacity. A tmpfs larger than RAM must not exhaust the reviewer budget.
const disk = budgetFor(base, { freeBytes: 8 * GIB, totalBytes: 20 * GIB, filesystem: "other" });
const tmpfs = budgetFor(base, { freeBytes: 8 * GIB, totalBytes: 20 * GIB, filesystem: "tmpfs" });
assert(tmpfs.lensSlots < disk.lensSlots, "used tmpfs space is charged against reviewer memory");
const flatTmpfs = budgetFor({
  ...base,
  tempFreeBytes: 8 * GIB,
  tempTotalBytes: 20 * GIB,
  tempIsTmpfs: true,
});
assert.equal(flatTmpfs.lensSlots, tmpfs.lensSlots, "flat host-resource input has the same tmpfs charge");
assert.equal(
  tmpfs.lensSlots,
  2,
  "only tmpfs space already in use reduces the memory available to reviewers",
);
const oversizedTmpfs = budgetFor(base, {
  freeBytes: 57 * GIB,
  totalBytes: 64 * GIB,
  filesystem: "tmpfs",
});
assert(oversizedTmpfs.lensSlots > 0, "tmpfs capacity larger than RAM does not exhaust reviewer admission");

// The mount-table reader uses the longest containing mount and decodes the
// escaped mount-point form used by procfs.
const scratch = mkdtempSync(path.join(os.tmpdir(), "reviewer-resources-"));
try {
  const mounts = path.join(scratch, "mounts");
  writeFileSync(mounts, `tmpfs ${scratch} tmpfs rw 0 0\n`);
  assert.equal(tempFilesystem(scratch, mounts), "tmpfs");
  const measured = readTempResources(scratch, mounts);
  assert(measured !== undefined && measured.filesystem === "tmpfs", "statfs and mount type agree");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// AC3: only failed bash tool results are evidence; reviewer prose and a
// successful command carrying the same words are not misclassified.
const noSpace: PiMessage = {
  role: "toolResult",
  toolName: "bash",
  isError: true,
  content: [{ type: "text", text: "cargo test: No space left on device" }],
};
assert.deepEqual(resourceExhaustionFromMessage(noSpace), { temp: true, memory: false });
assert.deepEqual(
  resourceExhaustionFromMessage({
    role: "toolResult",
    toolName: "codemode",
    isError: false,
    content: [],
    nestedCalls: {
      complete: true,
      calls: [{ id: "nested-1", name: "bash", status: "error", error: "EDQUOT" }],
    },
  }),
  { temp: true, memory: false },
  "nested codemode bash failures are included",
);
const killedEvent: PiJsonEvent = {
  type: "tool_execution_end",
  toolName: "bash",
  isError: true,
  result: { stderr: "compiler signal: 9, SIGKILL" },
};
const killed = resourceExhaustionFromEvent(killedEvent);
assert.deepEqual(killed, { temp: false, memory: true });
assert.deepEqual(
  resourceExhaustionFromProcess("", { ok: false, exitCode: 137 }),
  { temp: false, memory: true },
  "SIGKILL's conventional exit status is memory evidence when the harness did not kill it",
);
assert.deepEqual(
  resourceExhaustionFromProcess("", { ok: false, exitCode: null }, "SIGKILL"),
  { temp: false, memory: true },
  "an OS SIGKILL is memory evidence when the harness did not cause it",
);
assert.deepEqual(
  resourceExhaustionFromProcess("No space left on device", { ok: false, exitCode: 1 }),
  { temp: true, memory: false },
  "a failed process can disclose exhaustion when no tool result arrived",
);
assert.equal(
  resourceExhaustionFromProcess("SIGKILL", { ok: false, killCause: "timeout", exitCode: null }),
  undefined,
  "a harness kill is not attributed to memory exhaustion",
);
const harnessKillTracker = createResourceExhaustionTracker();
harnessKillTracker.observe(killedEvent);
const harnessKilledResult: DispatchResult = {
  role: "adversarial-developer",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: null,
  killCause: "timeout",
  resourceExhaustion: { temp: false, memory: true },
};
harnessKillTracker.apply(harnessKilledResult, "SIGKILL", null);
assert.equal(
  harnessKilledResult.resourceExhaustion,
  undefined,
  "raw SIGKILL evidence is suppressed when the harness caused the kill",
);
const explicitOomTracker = createResourceExhaustionTracker();
explicitOomTracker.observe({
  ...killedEvent,
  result: { stderr: "out of memory; compiler SIGKILL" },
});
const explicitOomResult: DispatchResult = { ...harnessKilledResult, resourceExhaustion: undefined };
explicitOomTracker.apply(explicitOomResult, "out of memory; compiler SIGKILL", null);
assert.deepEqual(
  explicitOomResult.resourceExhaustion,
  { temp: false, memory: true },
  "a harness stop does not hide an independently reported OOM",
);
const postVerdictTracker = createResourceExhaustionTracker();
postVerdictTracker.observe(killedEvent);
const postVerdictResult: DispatchResult = {
  ...harnessKilledResult,
  ok: true,
  killCause: undefined,
  reviewStopReason: "review-post-verdict",
  resourceExhaustion: { temp: false, memory: true },
};
postVerdictTracker.apply(postVerdictResult, "SIGKILL", "SIGKILL");
assert.equal(
  postVerdictResult.resourceExhaustion,
  undefined,
  "a post-verdict harness stop is not reported as OOM",
);
assert.equal(
  resourceExhaustionFromMessage({ ...noSpace, isError: false }),
  undefined,
  "a successful command is not exhaustion evidence",
);
assert.equal(
  resourceExhaustionFromMessage({
    ...noSpace,
    role: "assistant",
    content: [{ type: "text", text: "No space left on device" }],
  }),
  undefined,
  "reviewer prose is not command evidence",
);
const collapsed = collapseEvents(
  { type: "agent_end", messages: [noSpace] } as PiJsonEvent,
  null,
  "code-review-specialist",
  1,
  0,
  "",
);
assert.deepEqual(collapsed.resourceExhaustion, { temp: true, memory: false });
const segments = createDispatchSegments();
segments.observe({ type: "agent_end", messages: [noSpace] } as PiJsonEvent);
segments.observe({ type: "agent_end", messages: [] } as PiJsonEvent);
const acrossSegments = collapseDispatch(segments, null, "code-review-specialist", 1, 0, "");
assert.deepEqual(acrossSegments.resourceExhaustion, { temp: true, memory: false });
assert.doesNotThrow(
  () =>
    resourceExhaustionFromEvent({
      type: "agent_end",
      messages: {},
    } as unknown as PiJsonEvent),
  "a malformed raw event is ignored instead of breaking the spawn observer",
);
assert.doesNotThrow(() =>
  resourceExhaustionFromEvent({
    type: "tool_execution_end",
    toolName: "bash",
    isError: true,
    result: { toJSON: () => undefined },
  }),
);

const tally = createUsageTally();
const child: DispatchResult = {
  role: "adversarial-developer",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
  resourceExhaustion: { temp: false, memory: true },
};
tally.accumulate(child);
const loopResult: DispatchResult = {
  role: "adversarial-loop",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
};
assert.equal(tally.decorate(loopResult).resourceExhaustedReviews, 1, "adversarial rounds retain the count");
const adversarialReport = formatSingleReport("job-1", "adversarial_loop", {
  ...tally.decorate(loopResult),
  text: "REJECTED",
});
assert(
  adversarialReport.includes("Resource exhaustion: 1 review had a command fail"),
  "the actual async round report discloses the count",
);
const fixerTally = createUsageTally();
fixerTally.accumulate({ ...child, role: "developer" });
assert.equal(fixerTally.decorate(loopResult).resourceExhaustedReviews, undefined, "fixer failures are not reviewer counts");
const phaseTally = createUsageTally();
phaseTally.accumulateUsageOnly(child);
phaseTally.accumulateUsageOnly(child);
phaseTally.noteReview(child, 1);
assert.equal(
  phaseTally.decorate(loopResult).resourceExhaustedReviews,
  1,
  "retry attempts count as one review",
);
assert.equal(
  phaseTally.decorate({ ...loopResult, role: "developer" }).resourceExhaustedReviews,
  undefined,
  "a fixer result does not inherit the reviewer count",
);
const retryTally = createUsageTally();
const attempts = [
  child,
  { ...child, ok: true, exitCode: 0, resourceExhaustion: undefined },
];
let attempt = 0;
const retried = await runPhaseWithInfraRetry(
  "adversarial-developer",
  "round-review",
  "review",
  undefined,
  {
    runPhase: async () => attempts[attempt++] ?? child,
    accumulate: retryTally.accumulate,
    accumulateReviewAttempt: retryTally.accumulateReviewAttempt,
    signal: new AbortController().signal,
  },
);
retryTally.noteReview(retried, 1);
assert.deepEqual(retried.resourceExhaustion, { temp: false, memory: true });
assert.equal(
  retryTally.decorate(loopResult).resourceExhaustedReviews,
  1,
  "a failed attempt followed by a successful retry is still one review",
);

const lens = (name: string, resourceExhaustion?: LensRunResult["resourceExhaustion"]): LensRunResult => ({
  lens: name,
  ok: false,
  ms: 1,
  startMs: 0,
  findings: [],
  attempts: 1,
  blocked: true,
  resourceExhaustion,
});
const summary = normalExitSummary({
  verdict: "REVIEW_INCOMPLETE",
  reported: [],
  lensResults: [lens("SECURITY", { temp: true, memory: false }), lens("PERFORMANCE")],
  found: { reported: [], suppressed: [], resolved: [], fields: {} },
  delta: undefined,
});
assert.equal(summary.resourceExhaustedReviews, 1, "the round counts reviews, not commands");
const roundText = renderSummary(summary, 4);
assert(roundText.includes("Resource exhaustion: 1 review had a command fail"), "round result discloses the count");
const streakText = renderSummary({ ...summary, verdict: "REVIEW_INCOMPLETE_STREAK" }, 4);
assert(
  streakText.includes("Resource exhaustion: 1 review had a command fail"),
  "early-return round results retain the resource disclosure",
);

// AC4: the same count survives the durable ticket-review record and reaches
// the PR body through its existing disclosure renderer.
const record: TicketReviewRecord = {
  rounds: 1,
  complete: false,
  left: [],
  resourceExhaustedReviews: 2,
};
assert(ticketReviewDisclosure(record).includes("2 reviews had a command fail"), "PR disclosure names the count");
const delivered = await reviewDelivered({
  issue: 3536,
  base: "a".repeat(40),
  head: "b".repeat(40),
  branch: "lean/issue-3536",
  criteria: "",
  review: async () => ({ complete: true, resourceExhaustedReviews: 2, rows: [] }),
  diff: async () => "",
  fix: async () => ({ head: "b".repeat(40), verify: { verdict: "green", reason: "ok" } }),
  room: () => 100,
});
assert.equal(delivered.record.resourceExhaustedReviews, 2, "reviewDelivered carries the count into the PR record");
const body = publishBody({
  issue: 3536,
  spec: { problem: "p", size: "S", criteria: [] },
  draft: false,
  version: "1.0.0",
  models: {},
  baseSha: "a".repeat(40),
  head: "b".repeat(40),
  ticketReview: record,
});
assert(body.includes("reviewer resource exhaustion: 2 reviews had a command fail"), "PR body names the count");
assert.equal(resourceExhaustionSentence(1), "1 review had a command fail because of insufficient temp-directory space or memory");

console.log("reviewer resource tests passed");

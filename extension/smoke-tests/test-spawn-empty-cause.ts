#!/usr/bin/env bun
/** Offline contract for dispatches that end without an answer. */

import { formatBatchReport, formatSingleReport } from "../src/async-jobs-report.ts";
import {
  classifyNoChildReason,
  dispatchCause,
  dispatchCauseText,
  dispatchExitText,
  isDispatchStartedFailure,
  isEmptyDispatchResult,
  isNoChildFailure,
  markDispatchStarted,
  noChildStartedResult,
  realExitCode,
  terminalFromExit,
  withDispatchCauseFallback,
  withDispatchOutcome,
} from "../src/dispatch-empty-cause.ts";
import { dispatchUsageCauseText, dispatchUsageRow } from "../src/lean/step-budget.ts";
import { dispatchesProblem, validatedDispatches } from "../src/lean/state-dispatches.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function result(over: Partial<DispatchResult> = {}): DispatchResult {
  return {
    role: "developer",
    ok: false,
    text: "",
    toolUses: [],
    ms: 1,
    exitCode: null,
    ...over,
  };
}

for (const [message, reason] of [
  ["child-guards extension unavailable", "guard-companion-missing"],
  ["FORBID_LIVE_SPAWN", "live-spawn-forbidden"],
  ["Unknown role: nobody", "spawn-refused"],
  ["preflight failed", "preflight-failure"],
  ["reporter extension missing", "reporter-extension-missing"],
  ["host-wide spawn bound", "host-spawn-slot-refused"],
  ["50 jobs already in flight", "job-table-full"],
  ["aborted before start", "aborted-before-start"],
] as const) {
  assert(classifyNoChildReason(new Error(message)) === reason, `named no-child reason: ${reason}`);
  const durable = dispatchUsageRow(noChildStartedResult("developer", new Error(message), 1));
  assert(durable.causeReason === reason, `durable no-child reason: ${reason}`);
  assert(dispatchesProblem([durable]) === undefined, `valid durable no-child row: ${reason}`);
}

const startedFailure = markDispatchStarted(new Error("spawn failed after a pid"));
assert(isDispatchStartedFailure(startedFailure), "a post-pid failure is marked at the spawn boundary");
assert(!isNoChildFailure(startedFailure), "a post-pid failure is never reclassified as no child started");
assert(isNoChildFailure(new Error("spawn ENOENT")), "a pre-pid spawn error is a refusal");
assert(!isNoChildFailure(new Error("aborted by killJob")), "an abort during work is not a pre-spawn refusal");

const noChild = noChildStartedResult("developer", new Error("spawn ENOENT"), 1);
assert(noChild.cause === "no-child-started", "a pre-spawn throw has a no-child-started cause");
assert(noChild.causeReason === "spawn-refused", "the reason is an enum value, not a thrown message");
assert(noChild.started === false && noChild.exitCode === null, "no child publishes no pid or exit status");
assert(noChild.terminal?.kind === "none", "no child has no terminal process state");
assert(!dispatchCauseText(noChild).includes("exit -2"), "a synthetic negative status is never rendered");

const aborted = noChildStartedResult("developer", new Error("aborted"), 0, true);
assert(aborted.causeReason === "aborted-before-start", "an abort before spawn keeps its own reason");
assert(aborted.killCause === "abort", "the abort kill cause survives for retry readers");

const rows = [
  result({ started: true, terminal: terminalFromExit(2, null), exitCode: 2 }),
  result({ started: true, terminal: terminalFromExit(null, "SIGTERM"), exitCode: null }),
  result({ started: true, terminal: terminalFromExit(0, null), exitCode: 0, killCause: "child-bound" }),
  result({ started: true, terminal: terminalFromExit(0, null), exitCode: 0 }),
  result({ text: "done", started: true, terminal: terminalFromExit(0, null), exitCode: 0, ok: true }),
] as const;
const causes = rows.map(dispatchCause);
assert(causes[0] === "child-exited-with-status", "a non-zero status is its own empty-outcome cause");
assert(causes[1] === "child-killed-by-signal", "an outside signal is distinct from a status exit");
assert(causes[2] === "killed-at-bound", "a bound kill wins over the process status");
assert(causes[3] === "ran-without-output", "a clean silent child ran and printed nothing");
assert(causes[4] === "output", "a child with output is not misclassified as empty");
assert(new Set(causes).size === causes.length, "each cause row has a distinct observable value");
const causeWords = [
  "child exited with status 2",
  "child killed by signal SIGTERM",
  "child killed at its bound",
  "child ran and printed nothing",
  "child produced output",
];
for (const [i, durableResult] of rows.entries()) {
  const durable = dispatchUsageRow(durableResult);
  assert(durable.cause === causes[i], `durable cause row ${String(i)} keeps its cause`);
  assert(dispatchesProblem([durable]) === undefined, `durable cause row ${String(i)} loads`);
  const expected = causeWords[i];
  assert(
    expected !== undefined && dispatchUsageCauseText(durable).includes(expected),
    `durable cause row ${String(i)} renders its own cause`,
  );
}
for (const [i, durableResult] of rows.slice(0, 4).entries()) {
  const report = formatBatchReport({
    batchLabel: "empty-causes",
    batchId: "batch",
    startedAt: Date.now(),
    members: [{ jobId: `job-${String(i)}`, label: "developer", result: durableResult }],
  });
  assert(
    report.includes(causeWords[i] ?? "missing-cause"),
    `batch report row ${String(i)} names its own cause`,
  );
  const single = formatSingleReport(`job-${String(i)}`, "developer", durableResult);
  assert(
    single.includes(causeWords[i] ?? "missing-cause"),
    `single report row ${String(i)} names its own cause`,
  );
}

for (const killCause of ["abort", "loop", "refusal-loop", "review-skill-reread"] as const) {
  const killed = result({
    started: true,
    terminal: terminalFromExit(0, null),
    exitCode: 0,
    killCause,
  });
  const text = dispatchCauseText(killed);
  assert(
    text.includes(killCause) && !text.includes("at its bound"),
    `harness kill ${killCause} keeps its distinct operator cause`,
  );
  assert(dispatchUsageRow(killed).killCause === killCause, `harness kill ${killCause} survives on the durable row`);
}

const withToolCall = result({
  text: "(no output)",
  toolUses: [{ type: "toolCall", name: "bash" }],
  started: true,
  terminal: { kind: "status", code: 0 },
  exitCode: 0,
});
assert(!isEmptyDispatchResult(withToolCall), "a tool call is output even beside a placeholder");
assert(dispatchCause(withToolCall) === "output", "a tool-calling child is not classified as silent");

const bare = result();
assert(dispatchCause(bare) === undefined, "an unrecorded legacy shape does not invent a cause");
const bareRow = dispatchUsageRow(bare);
assert(
  bareRow.cause === "no-child-started" && bareRow.started === false,
  "a legacy empty lean row keeps its paid record with a no-child-started cause",
);
assert(dispatchesProblem([bareRow]) === undefined, "the normalised legacy row loads loudly");
const legacyAbort = result({ exitCode: 137, killCause: "abort" });
assert(dispatchCause(legacyAbort) === "no-child-started", "the old aborted 137 is a no-child outcome");
assert(realExitCode(legacyAbort) === null, "the old aborted 137 is never a real exit status");
assert(
  realExitCode({ ...legacyAbort, started: true }) === null,
  "a kill status without a recorded terminal is not published",
);

const providerFailure = result({
  started: true,
  terminal: terminalFromExit(2, null),
  exitCode: 2,
  errorStop: { reason: "error", message: "provider disconnected" },
});
assert(dispatchCause(providerFailure) === "provider-error", "a provider error keeps its cause beside a numeric exit");
const providerBatch = formatBatchReport({
  batchLabel: "provider-empty",
  batchId: "batch",
  startedAt: Date.now(),
  members: [{ jobId: "provider", label: "developer", result: providerFailure }],
});
assert(
  providerBatch.includes("Provider request error: provider disconnected") &&
    providerBatch.includes("provider error and printed nothing"),
  "a provider-prefix batch report retains the empty-dispatch cause",
);

const fastInvalid = result({ exitCode: -2, ms: 1 });
assert(dispatchCause(fastInvalid) === "no-child-started", "a fast negative status cannot invent a process exit");
assert(realExitCode(fastInvalid) === null, "a negative status is not published as a real exit code");
const normalizedFastInvalid = withDispatchCauseFallback(fastInvalid);
assert(
  normalizedFastInvalid.cause === "no-child-started" &&
    normalizedFastInvalid.exitCode === null &&
    normalizedFastInvalid.started === false,
  "the caller result carries the no-child cause and drops the invented status",
);
const frozenInvalid = Object.freeze(result({ exitCode: -2 }));
const normalizedFrozen = withDispatchCauseFallback(frozenInvalid);
assert(
  normalizedFrozen.cause === "no-child-started" && frozenInvalid.exitCode === -2,
  "normalization does not mutate or require writable input results",
);
const normalizedStatus = withDispatchCauseFallback(result({ exitCode: 2 }));
assert(
  normalizedStatus.cause === "no-child-started" && normalizedStatus.started === false,
  "a pid-less numeric failure is not proof that a child ran",
);
const fastZero = withDispatchCauseFallback(result({ exitCode: 0, ms: 1 }));
assert(
  fastZero.cause === "no-child-started" && fastZero.terminal?.kind === "none" && fastZero.exitCode === null,
  "a fast zero status without a pid is normalized to no child started",
);
const fastZeroRow = dispatchUsageRow(result({ exitCode: 0, ms: 1 }));
assert(
  fastZeroRow.cause === "no-child-started" && fastZeroRow.started === false && fastZeroRow.terminal.kind === "none",
  "the lean row does not infer a child or terminal status from a legacy zero",
);
const recordedStatus = withDispatchCauseFallback(
  result({ started: true, terminal: terminalFromExit(2, null), exitCode: 2 }),
);
assert(
  recordedStatus.cause === "child-exited-with-status" && realExitCode(recordedStatus) === 2,
  "a recorded non-zero process status remains a real exit",
);
assert(realExitCode(noChild) === null, "a no-child result never has an exit code");
const reattached = result({
  cause: "reattached-without-replay",
  started: false,
  terminal: { kind: "none" },
  exitCode: null,
});
assert(dispatchCause(reattached) === "reattached-without-replay", "re-attach has its own cause");
assert(realExitCode(reattached) === null, "re-attach does not publish a fabricated zero exit");
const reattachedRow = dispatchUsageRow(reattached);
assert(reattachedRow.terminal.kind === "none", "a re-attach row has no invented terminal status");
assert(dispatchesProblem([reattachedRow]) === undefined, "a re-attach row is valid without an exit status");
const rebuiltNoChild = withDispatchOutcome(result({ exitCode: 2 }), false, {
  kind: "status",
  code: 2,
});
assert(
  rebuiltNoChild.terminal.kind === "none" &&
    rebuiltNoChild.exitCode === null &&
    rebuiltNoChild.cause === "no-child-started",
  "rebuilding a no-child result discards any stale terminal status",
);
const rebuiltReattach = withDispatchOutcome(reattached, true, { kind: "status", code: 0 });
assert(rebuiltReattach.cause === "reattached-without-replay", "the re-attach cause survives result rebuilding");
assert(rebuiltReattach.exitCode === null && rebuiltReattach.terminal.kind === "none", "rebuilding does not invent a re-attach exit");

const report = formatSingleReport("job", "developer", fastInvalid);
assert(report.includes("no child started"), "the single report names the no-child cause");
assert(!report.includes("exit -2") && !report.includes("exit ?"), "the report never renders an invented or unknown exit");

const staleNoChildRow = dispatchUsageRow(
  result({ started: false, terminal: { kind: "status", code: 2 }, exitCode: 2 }),
);
assert(
  staleNoChildRow.terminal.kind === "none" && staleNoChildRow.cause === "no-child-started",
  "a no-child lean row cannot carry a stale process status",
);
const staleBoundary = withDispatchCauseFallback(
  result({
    started: false,
    terminal: { kind: "status", code: 2 },
    exitCode: 2,
    cause: "no-child-started",
    causeReason: "spawn-refused",
  }),
);
assert(
  staleBoundary.terminal?.kind === "none" && staleBoundary.exitCode === null,
  "the caller boundary clears stale status facts from a no-child result",
);
const legacyBound = withDispatchCauseFallback(result({ exitCode: 137, killCause: "child-bound" }));
assert(
  legacyBound.cause === "no-child-started" && legacyBound.exitCode === null && legacyBound.terminal?.kind === "none",
  "a pid-less legacy bound status is not published as a child exit",
);
const invalidTerminal = withDispatchCauseFallback(
  result({ started: true, terminal: { kind: "status", code: -2 }, exitCode: -2 }),
);
assert(
  invalidTerminal.terminal?.kind === "none" && invalidTerminal.exitCode === null && realExitCode(invalidTerminal) === null,
  "an invalid terminal status is never rendered as a real exit",
);
assert(!dispatchExitText(invalidTerminal).includes("-2"), "invalid terminal text never leaks a negative status");

const row = dispatchUsageRow(noChild);
assert(row.cause === "no-child-started", "the lean dispatch row carries the cause");
assert(row.started === false && row.terminal?.kind === "none", "the lean row carries the discriminator");
assert(dispatchesProblem([row]) === undefined, "a cause-bearing lean row is valid");
const missingCause = { ...row, cause: undefined };
assert(dispatchesProblem([missingCause]) !== undefined, "a missing lean cause is refused loudly");
let missingCauseThrew = false;
try {
  validatedDispatches([missingCause]);
} catch {
  missingCauseThrew = true;
}
assert(missingCauseThrew, "the durable loader throws for a missing cause");
let unknownCauseThrew = false;
try {
  validatedDispatches([{ ...row, cause: "invented-cause" }]);
} catch {
  unknownCauseThrew = true;
}
assert(unknownCauseThrew, "the durable loader throws for an unknown cause");
const incoherentRow = { ...dispatchUsageRow(rows[0]!), cause: "ran-without-output" as const };
assert(
  dispatchesProblem([incoherentRow]) !== undefined,
  "a durable cause cannot contradict its terminal status",
);

console.log(`\nexit ${exit}`);
process.exit(exit);

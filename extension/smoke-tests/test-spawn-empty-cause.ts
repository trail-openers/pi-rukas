#!/usr/bin/env bun
/** Offline contract for dispatches that end without an answer. */

import { formatBatchReport, formatSingleReport } from "../src/async-jobs-report.ts";
import {
  dispatchCause,
  dispatchCauseText,
  dispatchResultForError,
  hasDispatchFailureCause,
  isEmptyDispatchFailure,
  noChildStartedResult,
  realExitCode,
  terminalFromExit,
  withDispatchCauseFallback,
  withDispatchOutcome,
} from "../src/dispatch-empty-cause.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import { dispatchesProblem } from "../src/lean/state-dispatches.ts";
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

const noChild = noChildStartedResult("developer", new Error("spawn ENOENT"), 1);
assert(noChild.cause === "no-child-started", "a pre-spawn refusal has a closed cause");
assert(noChild.causeReason === "spawn-refused", "the refusal reason is a stable enum value");
assert(noChild.started === false && noChild.exitCode === null, "no child publishes no process status");
assert(dispatchResultForError(noChild) === undefined, "a result is not an error metadata carrier");

const aborted = noChildStartedResult("developer", new Error("aborted"), 0, true);
assert(aborted.causeReason === "aborted-before-start", "an abort before spawn has its own reason");
assert(aborted.killCause === "abort", "the abort cause survives for retry readers");

const rows = [
  result({ started: true, terminal: terminalFromExit(2, null), exitCode: 2 }),
  result({ started: true, terminal: terminalFromExit(null, "SIGTERM"), exitCode: null }),
  result({ started: true, terminal: terminalFromExit(0, null), exitCode: 0, killCause: "child-bound" }),
  result({ started: true, terminal: terminalFromExit(0, null), exitCode: 0, ok: true }),
] as const;
const causes = rows.map(dispatchCause);
assert(causes[0] === "child-exited-with-status", "a non-zero status is its own cause");
assert(causes[1] === "child-killed-by-signal", "an outside signal is its own cause");
assert(causes[2] === "killed-at-bound", "a bound kill is distinct from an outside signal");
assert(causes[3] === "ran-without-output", "a clean silent child has its own cause");
assert(new Set(causes).size === causes.length, "the cause rows do not collapse together");

for (const [i, child] of rows.entries()) {
  const durable = dispatchUsageRow(child);
  assert(durable.cause === causes[i], `lean row ${String(i)} keeps its cause`);
  assert(durable.started === true && durable.terminal !== undefined, `lean row ${String(i)} keeps process facts`);
  assert(dispatchesProblem([durable]) === undefined, `lean row ${String(i)} validates`);
  const single = formatSingleReport(`job-${String(i)}`, "developer", child);
  const batch = formatBatchReport({
    batchLabel: "empty-causes",
    batchId: "batch",
    startedAt: Date.now(),
    members: [{ jobId: `job-${String(i)}`, label: "developer", result: child }],
  });
  assert(single.includes(dispatchCauseText(child)), `single report ${String(i)} names its cause`);
  assert(batch.includes(dispatchCauseText(child)), `batch report ${String(i)} names its cause`);
}

assert(dispatchCause({ exitCode: null }) === undefined, "a bare partial result invents no cause");
const legacyFailure = result({ exitCode: 1, ms: 1000 });
assert(legacyFailure.cause === undefined, "a legacy failure keeps its original shape");
const legacyFailureNormalized = withDispatchCauseFallback(legacyFailure);
assert(legacyFailureNormalized.cause === "child-exited-with-status", "a legacy non-zero status remains a real failure");
assert(legacyFailureNormalized.exitCode === 1, "a legacy non-zero status is not erased");
const syntheticBound = result({ exitCode: 143, ms: 1 });
assert(dispatchCause(syntheticBound) === "no-child-started", "an invented bound status is no child started");
assert(realExitCode(syntheticBound) === null, "an invented bound status is not a process status");

const fastInvalid = result({ exitCode: -2, ms: 1 });
assert(dispatchCause(fastInvalid) === "no-child-started", "a fast pid-less negative status is no child started");
assert(realExitCode(fastInvalid) === null, "a negative status is not a real process status");
const normalized = withDispatchCauseFallback(fastInvalid);
assert(normalized.cause === "no-child-started" && normalized.exitCode === null, "the caller boundary removes an invented status");
assert(!formatSingleReport("job", "developer", fastInvalid).includes("exit -2"), "reports never render an invented exit");

const legacyQuiet = result({ ok: true, exitCode: 0, ms: 1000 });
assert(legacyQuiet.cause === undefined, "a bare legacy result is not given invented process facts");
const legacyNormalized = withDispatchCauseFallback(legacyQuiet);
assert(legacyNormalized.cause === "no-child-started", "an empty result without pid evidence is not promoted to a real child");
assert(legacyNormalized.ok === true, "normalising a legacy cause does not change its retry outcome");
const fastChild = result({ started: true, terminal: terminalFromExit(0, null), exitCode: 0, ms: 1, ok: true });
assert(dispatchCause(fastChild) === "ran-without-output", "a recorded pid decides the cause even at 1ms");
const fastLegacy = result({ ok: true, exitCode: 0, ms: 1 });
assert(dispatchCause(fastLegacy) === "no-child-started", "duration does not promote a pid-less legacy row");
const startedZero = withDispatchCauseFallback(
  result({ text: "", ok: true, started: true, exitCode: 0 }),
);
assert(
  startedZero.terminal?.kind === "status" && startedZero.exitCode === 0,
  "an explicitly started legacy child keeps its real zero status",
);
const providerRow = dispatchUsageRow(result({
  errorStop: { reason: "error", message: "provider unavailable" },
  exitCode: 0,
  ms: 1000,
}));
assert(dispatchesProblem([providerRow]) === undefined, "a legacy provider error keeps its existing lean cause");
const missingLeanCause = dispatchUsageRow(result({ ok: true, exitCode: 0, ms: 1000 }));
const withoutCause = {
  role: missingLeanCause.role,
  ms: missingLeanCause.ms,
  ok: missingLeanCause.ok,
  usage: missingLeanCause.usage,
};
assert(dispatchesProblem([withoutCause]) === undefined, "a schema-1 row without cause facts still loads");
assert(
  dispatchesProblem([{ ...withoutCause, started: true }]) !== undefined,
  "a partial new row without a cause is refused loudly",
);

const reattached = result({ cause: "reattached-without-replay", exitCode: 0, ms: 1000, ok: true });
assert(dispatchCause(reattached) === "reattached-without-replay", "a re-attach without replay has its own cause");
const reattachedNormalized = withDispatchCauseFallback(reattached);
assert(reattachedNormalized.exitCode === null && reattachedNormalized.terminal?.kind === "none", "a re-attach publishes no fabricated zero status");
assert(dispatchesProblem([dispatchUsageRow(reattached)]) === undefined, "a re-attach row validates");
const inventedAbort = result({ exitCode: 143, killCause: "abort", ms: 0 });
const inventedAbortNormalized = withDispatchCauseFallback(inventedAbort);
assert(inventedAbortNormalized.exitCode === null && inventedAbortNormalized.causeReason === "aborted-before-start", "an invented abort status becomes a no-child abort cause");

const thinkingOnly = result({
  text: "(thinking content only - no text output)",
  ok: true,
  started: true,
  terminal: terminalFromExit(0, null),
  exitCode: 0,
});
assert(
  formatSingleReport("job-thinking", "developer", thinkingOnly).includes(
    "(thinking content only - no text output)",
  ),
  "a thinking-only placeholder survives beside its cause",
);

const output = result({ text: "done", ok: true, started: true, terminal: terminalFromExit(0, null), exitCode: 0 });
assert(dispatchCause(output) === "output", "output is not an empty-outcome cause");
const withToolCall = result({
  text: "(no output)",
  toolUses: [{ type: "toolCall", name: "bash" }],
  started: true,
  terminal: terminalFromExit(0, null),
  exitCode: 0,
});
assert(dispatchCause(withToolCall) === "output", "a tool call is output even beside a placeholder");
const finalizedOutput = withDispatchOutcome(
  output,
  true,
  terminalFromExit(0, null),
  undefined,
  false,
  false,
);
assert(
  finalizedOutput.started === true && finalizedOutput.terminal?.kind === "status",
  "the real spawn finalizer records process facts beside output",
);
assert(finalizedOutput.cause === "output", "output keeps its distinct non-empty cause");

const killProvider = result({
  killCause: "timeout",
  errorStop: { reason: "error", message: "provider unavailable" },
  exitCode: 143,
  ms: 1,
});
assert(dispatchCause(killProvider) === "killed-at-bound", "a recorded bound kill outranks provider error");
assert(
  formatSingleReport("job-kill-provider", "developer", killProvider).includes("self-killed: wall-clock timeout"),
  "the report keeps the kill headline when provider and kill facts coincide",
);

const fastPositive = result({ exitCode: 2, ms: 1 });
assert(dispatchCause(fastPositive) === "no-child-started", "a fast pid-less positive status is not a child exit");
assert(realExitCode(fastPositive) === null, "a fast pid-less positive status is not a real exit");
assert(
  withDispatchCauseFallback(fastPositive).exitCode === null,
  "normalisation removes a fast invented positive status",
);

const boundSynthetic = result({ exitCode: 143, killCause: "child-bound", ms: 1 });
assert(dispatchCause(boundSynthetic) === "killed-at-bound", "a recorded bound kill survives a synthetic status");
const boundNormalized = withDispatchCauseFallback(boundSynthetic);
assert(boundNormalized.exitCode === null, "a bound kill does not publish its synthetic status");
assert(dispatchesProblem([dispatchUsageRow(boundSynthetic)]) === undefined, "a bound-kill row remains valid");

const partialFailure = result({
  text: "partial review",
  ok: false,
  started: true,
  terminal: terminalFromExit(2, null),
  exitCode: 2,
  cause: "child-exited-with-status",
});
assert(dispatchCause(partialFailure) === "child-exited-with-status", "partial output does not hide a recorded failure cause");
assert(hasDispatchFailureCause(partialFailure), "a failed partial result retains its failure cause");

const startedSynthetic = withDispatchCauseFallback(result({ started: true, exitCode: 143, ms: 1000 }));
assert(startedSynthetic.terminal?.kind !== "status" || startedSynthetic.terminal.code !== 143, "normalisation does not invent terminal 143");
assert(dispatchesProblem([dispatchUsageRow(startedSynthetic)]) === undefined, "normalised synthetic status produces a valid row");

const syntheticInfra = result({ text: "infrastructure failure", exitCode: null, ms: 1000 });
const syntheticInfraRow = dispatchUsageRow(syntheticInfra);
assert(syntheticInfraRow.started === false, "parent prose does not prove a child started");
assert(syntheticInfraRow.cause === "no-child-started", "a parent-only empty process result keeps no-child cause");
assert(syntheticInfraRow.terminal?.kind === "none", "a parent-only result has no terminal process fact");
assert(dispatchesProblem([syntheticInfraRow]) === undefined, "the parent-only durable row validates");

const legacySuccess = result({ ok: true, exitCode: 0, ms: 1000 });
assert(!isEmptyDispatchFailure(legacySuccess), "an legacy successful result keeps its settled outcome");

console.log(`\nexit ${exit}`);
process.exit(exit);

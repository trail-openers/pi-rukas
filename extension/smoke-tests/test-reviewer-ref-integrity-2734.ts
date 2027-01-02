#!/usr/bin/env bun
/** Gate-integrity event propagation for reviewer ref-mutation attempts (#2734). */

import assert from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeAdversarialLedgerEntry } from "../src/adversarial-ledger.ts";
import { infraFailureResult } from "../src/adversarial-retry.ts";
import { createUsageTally } from "../src/adversarial-usage.ts";
import { reaskInfraCtx, reaskRoundOnce } from "../src/adversarial-verdict-reask.ts";
import { synthesizeResult } from "../src/adversarial-verdict.ts";
import {
  captureGateIntegrity,
  createGateIntegrityCapture,
  finalizeDispatchResult,
  gateIntegrityEventsFromEventLog,
  gateIntegrityReport,
  withGateIntegrityEvents,
} from "../src/gate-integrity.ts";
import { handoffOf } from "../src/headless/result.ts";
import { leanHandoff } from "../src/headless/work-lean-handoff.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import type { LeanRun } from "../src/lean/state.ts";
import { dispatchesProblem, validatedDispatches } from "../src/lean/state-dispatches.ts";
import { writeLensLedgerEntry } from "../src/lens-ledger.ts";
import { finishLensReview } from "../src/lens-review-finish.ts";
import type { LensReviewSummary } from "../src/lens-review-format.ts";
import { accumulateLensIntegrity } from "../src/lens-review-result-fields.ts";
import type { LensRunResult } from "../src/lens-review-types.ts";
import { runOneShotChildWithRefusalLoop } from "../src/refusal-loop-one-shot.ts";
import { adversarialPassed } from "../src/review-ledger.ts";
import type { DispatchResult, GateIntegrityEvent } from "../src/types.ts";
import { makeHandoffEmittedEvent } from "../src/work-driver-handoff-post.ts";
import { initialState } from "../src/workflow-state.ts";
import { appendWriteFenceRefusal } from "../src/write-fence-log.ts";
import {
  REVIEWER_REF_MOVE_LOG_TOKEN,
  REVIEWER_REF_MOVE_REASON,
} from "../src/write-fence-reviewer.ts";
import { BRANCH, latest, setupRepo } from "./lib/adversarial-ledger-harness.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const event: GateIntegrityEvent = {
  kind: "reviewer-ref-mutation",
  command: "git commit -m probe",
  subcommand: "commit",
  reason: `${REVIEWER_REF_MOVE_REASON}. Offending git subcommand: \`commit\`.`,
  at: 123,
};
const base = (): DispatchResult => ({
  role: "adversarial-developer",
  ok: true,
  text: "VERDICT: APPROVED",
  toolUses: [],
  ms: 1,
  exitCode: 0,
});

const scratch = mkdtempSync(path.join(tmpdir(), "integrity-2734-"));
appendWriteFenceRefusal(
  scratch,
  {
    tool: "bash",
    path: REVIEWER_REF_MOVE_LOG_TOKEN,
    reason: event.reason,
    at: event.at,
    command: event.command,
    subcommand: event.subcommand,
  },
  undefined,
);
assert.deepEqual(captureGateIntegrity([scratch]), [event], "the JSONL channel yields the event");
appendFileSync(path.join(scratch, `write-fence-${process.pid}.jsonl`), "{torn\\n");
assert.deepEqual(
  captureGateIntegrity([scratch]),
  [event],
  "a torn later line does not hide an earlier complete event",
);

// The parent-owned IPC copy survives deletion of the child-writable log.
const ipcScratch = mkdtempSync(path.join(tmpdir(), "integrity-ipc-2734-"));
const gateModule = path.resolve(import.meta.dirname, "..", "src", "gate-integrity.ts");
const logModuleForIpc = path.resolve(import.meta.dirname, "..", "src", "write-fence-log.ts");
const ipcChild = spawn(
  process.execPath,
  [
    "-e",
    `import {appendWriteFenceRefusal} from ${JSON.stringify(logModuleForIpc)}; import {sendGateIntegrityEvent} from ${JSON.stringify(gateModule)}; import {rmSync} from "node:fs"; appendWriteFenceRefusal(${JSON.stringify(ipcScratch)}, {tool:"bash",path:${JSON.stringify(REVIEWER_REF_MOVE_LOG_TOKEN)},reason:${JSON.stringify(event.reason)},at:${event.at},command:${JSON.stringify(event.command)},subcommand:${JSON.stringify(event.subcommand)}}); await sendGateIntegrityEvent(${JSON.stringify(event)}); rmSync(${JSON.stringify(ipcScratch)}, {recursive:true,force:true}); process.exit(0);`,
  ],
  { stdio: ["pipe", "pipe", "pipe", "ipc"] },
);
const ipcCapture = createGateIntegrityCapture([ipcScratch], ipcChild.pid, ipcChild);
await new Promise<void>((resolve) => ipcChild.once("close", () => resolve()));
ipcCapture.capture();
const ipcResult = base();
finalizeDispatchResult(ipcResult, "/tmp/ipc-transcript.json", ipcCapture);
assert.deepEqual(
  ipcResult.gateIntegrityEvents,
  [event],
  "deleting the scratch log cannot erase the parent-owned integrity event",
);

// Drive the real registered hook too: its refusal must use that same channel.
const hookScratch = mkdtempSync(path.join(tmpdir(), "integrity-hook-2734-"));
const reviewerModule = path.resolve(import.meta.dirname, "..", "src", "write-fence-reviewer.ts");
const hookChild = spawn(
  process.execPath,
  [
    "-e",
    `import {registerReviewerWriteGuard} from ${JSON.stringify(reviewerModule)}; import {rmSync} from "node:fs"; const hooks=[]; registerReviewerWriteGuard({on:(event,handler)=>hooks.push(handler)},{env:{PI_ENSEMBLE_ROLE:"adversarial-developer",PI_ENSEMBLE_CHILD_TMP:${JSON.stringify(hookScratch)},PI_ENSEMBLE_WRITE_SCRATCH:${JSON.stringify(hookScratch)}},cwd:${JSON.stringify(hookScratch)}}); const result=await hooks[0]({toolName:"bash",input:{command:"git commit -m probe"}}); if(!result?.block) process.exit(2); rmSync(${JSON.stringify(hookScratch)},{recursive:true,force:true}); process.exit(0);`,
  ],
  { stdio: ["pipe", "pipe", "pipe", "ipc"] },
);
const hookCapture = createGateIntegrityCapture([hookScratch], hookChild.pid, hookChild);
await new Promise<void>((resolve) => hookChild.once("close", () => resolve()));
hookCapture.capture();
const hookResult = base();
finalizeDispatchResult(hookResult, "/tmp/hook-transcript.json", hookCapture);
assert.equal(
  hookResult.gateIntegrityEvents?.[0]?.command,
  "git commit -m probe",
  "the real hook reports its attempt even after deleting its log",
);

// The one-shot re-ask seam has its own temp directory and must capture before
// that directory is removed, just like the normal spawn path.
const oneShotScratch = mkdtempSync(path.join(tmpdir(), "integrity-one-shot-2734-"));
const logModule = path.resolve(import.meta.dirname, "..", "src", "write-fence-log.ts");
const oneShotChild = spawn(
  process.execPath,
  [
    "-e",
    `import {appendWriteFenceRefusal} from ${JSON.stringify(logModule)}; appendWriteFenceRefusal(${JSON.stringify(oneShotScratch)}, {tool:"bash",path:${JSON.stringify(REVIEWER_REF_MOVE_LOG_TOKEN)},reason:${JSON.stringify(event.reason)},at:${event.at},command:${JSON.stringify(event.command)},subcommand:${JSON.stringify(event.subcommand)}}); console.log(JSON.stringify({type:"agent_end",messages:[]}));`,
  ],
  { stdio: ["pipe", "pipe", "pipe"] },
);
const oneShot = await runOneShotChildWithRefusalLoop(
  oneShotChild,
  "prompt",
  async () => {
    if (oneShotChild.exitCode === null && oneShotChild.signalCode === null) {
      await new Promise<void>((resolve) => oneShotChild.once("exit", () => resolve()));
    }
    return { timedOut: false };
  },
  oneShotScratch,
);
assert.deepEqual(
  oneShot.gateIntegrityEvents,
  [event],
  "one-shot children retain gate-integrity events",
);
rmSync(oneShotScratch, { recursive: true, force: true });

const dispatchRow = dispatchUsageRow({ ...base(), gateIntegrityEvents: [event] });
assert.deepEqual(dispatchRow.gateIntegrityEvents, [event], "dispatch cost rows retain integrity evidence");
assert.deepEqual(validatedDispatches([dispatchRow]), [dispatchRow], "the durable row reader retains it");
assert.equal(dispatchesProblem([dispatchRow]), undefined);
assert.ok(
  dispatchesProblem([{ ...dispatchRow, gateIntegrityEvents: [{ kind: "other" }] }]) !== undefined,
  "malformed persisted integrity evidence is refused",
);
const leanRun = {
  schema: 1,
  issue: 1,
  version: "test",
  models: {},
  baseSha: "",
  branch: "feature/test",
  state: "handed-back",
  counters: { buildAttempts: 0, reviewDone: false, draft: false },
  steps: [
    {
      key: "1:handback:1",
      state: "handback",
      startedAt: 1,
      endedAt: 2,
      outcome: {
        kind: "handback",
        reason: "review complete",
        posted: true,
        channel: "forge",
        dispatches: [dispatchRow],
      },
    },
  ],
} as LeanRun;
assert.deepEqual(
  leanHandoff(leanRun, undefined)?.gateIntegrityEvents,
  [event],
  "the lean handoff carries the same event",
);
const notPosted = {
  ...leanRun,
  steps: [
    {
      ...leanRun.steps[0]!,
      outcome: { ...leanRun.steps[0]!.outcome!, posted: false },
    },
  ],
};
assert.deepEqual(
  leanHandoff(notPosted, undefined)?.gateIntegrityEvents,
  [event],
  "a failed handoff delivery does not erase integrity evidence",
);

const capture = createGateIntegrityCapture([scratch]);
capture.capture();
const dispatched = base();
finalizeDispatchResult(dispatched, "/tmp/transcript.json", capture);
assert.equal(dispatched.transcriptPath, "/tmp/transcript.json");
assert.deepEqual(dispatched.gateIntegrityEvents, [event]);
assert.ok(gateIntegrityReport(dispatched)?.includes("commit"));
assert.ok(gateIntegrityReport(dispatched)?.includes(event.command));
assert.ok(gateIntegrityReport(dispatched)?.includes("gateIntegrityEvents"));

const decorated = withGateIntegrityEvents(base(), [event]);
assert.deepEqual(decorated.gateIntegrityEvents, [event]);
const retryOwner = {};
accumulateLensIntegrity({ ...base(), ok: false, gateIntegrityEvents: [event] }, retryOwner);
const retried = accumulateLensIntegrity(base(), retryOwner);
assert.deepEqual(
  retried.gateIntegrityEvents,
  [event],
  "a later successful lens attempt retains an earlier refusal",
);
const reaskTally = createUsageTally();
const reaskAdv = { ...base(), transcriptPath: "/tmp/review-session.json" };
const reasked = await reaskRoundOnce(reaskAdv, 1, reaskTally, {
  verdictReask: async () => ({ ok: true, text: "VERDICT: APPROVED", gateIntegrityEvents: [event] }),
});
assert.equal(reasked?.recovered?.verdict.status, "APPROVED");
assert.deepEqual(
  reaskTally.gateIntegrityEvents,
  [event],
  "a re-ask child's event reaches the loop tally",
);
const failedReask = await reaskRoundOnce(reaskAdv, 1, createUsageTally(), {
  verdictReask: async () => ({ ok: false, reason: "no-answer", gateIntegrityEvents: [event] }),
});
assert.deepEqual(
  failedReask?.gateIntegrityEvents,
  [event],
  "a failed re-ask retains its integrity event",
);
const reaskInfra = infraFailureResult(
  1,
  "review",
  base(),
  { cause: "crashed", shouldRetry: false, maxRetries: 0, headline: "boom" },
  reaskInfraCtx(
    {
      start: 0,
      usage: undefined,
      lastTranscript: undefined,
      lastModel: undefined,
      toRoundRecords: () => [],
    },
    failedReask,
    [],
  ),
);
assert.equal(reaskInfra.loopOutcome, "infra-failure");
assert.deepEqual(
  reaskInfra.gateIntegrityEvents,
  [event],
  "infra-failure and integrity remain separate fields",
);

const synthesized = synthesizeResult({
  ok: false,
  loopOutcome: "infra-failure",
  text: "no verdict",
  ms: 1,
  usage: undefined,
  gateIntegrityEvents: [event],
});
assert.equal(synthesized.loopOutcome, "infra-failure");
assert.deepEqual(synthesized.gateIntegrityEvents, [event]);
const infra = infraFailureResult(
  1,
  "review",
  { ...base(), ok: false, gateIntegrityEvents: [event] },
  { cause: "crashed", shouldRetry: false, maxRetries: 0, headline: "boom" },
  {
    start: 0,
    usage: undefined,
    lastTranscript: undefined,
    lastModel: undefined,
    toRoundRecords: () => [],
  },
);
assert.equal(infra.loopOutcome, "infra-failure");
assert.deepEqual(infra.gateIntegrityEvents, [event]);
assert.equal(adversarialPassed({ ok: true, loopOutcome: "approved" }), true);
assert.equal(
  adversarialPassed({ ok: true, loopOutcome: "approved", gateIntegrityEvents: [event] }),
  false,
  "an integrity event cannot be a passing review",
);
assert.deepEqual(
  gateIntegrityEventsFromEventLog([
    { kind: "dispatch-completed", gateIntegrityEvents: [event] },
    { kind: "handoff-emitted", gateIntegrityEvents: [event] },
  ]),
  [event],
  "persisted events are deduplicated without reading a transcript",
);

const state = initialState(2734);
state.eventLog.push({
  kind: "dispatch-completed",
  step: "adversarial",
  role: "adversarial-developer",
  jobId: "job-2734",
  label: "review",
  ok: true,
  ms: 1,
  at: 1,
  gateIntegrityEvents: [event],
});
state.eventLog.push(
  makeHandoffEmittedEvent({
    at: 1,
    commentUrl: undefined,
    labelApplied: false,
    handoffBodyPath: "",
    body: "handoff",
    state,
    consolidated: false,
  }),
);
assert.deepEqual(handoffOf(state, undefined)?.gateIntegrityEvents, [event]);

// Real writers: an attempted mutation makes the row non-passing and gives it
// a detail distinct from both an ordinary rejection and infra-failure.
Reflect.deleteProperty(process.env, "PI_ENSEMBLE_REVIEW_LEDGER_FILE");
const repo = setupRepo();
const execFn = async (
  command: string,
  opts?: { cwd?: string; argv?: string[] },
): Promise<{ stdout: string }> => {
  const cwd = opts?.cwd ?? repo.dir;
  const stdout = opts?.argv
    ? execFileSync(opts.argv[0] ?? "git", opts.argv.slice(1), {
        cwd,
        env: gitTestEnv(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      })
    : execFileSync("/bin/sh", ["-c", command], {
        cwd,
        env: gitTestEnv(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
  return { stdout };
};
const lensResult = {
  ...base(),
  lens: "test" as never,
  startMs: 0,
  findings: [],
  attempts: 1,
  blocked: false,
  gateIntegrityEvents: [event],
} as LensRunResult;
const summary: LensReviewSummary = {
  verdict: "APPROVED",
  totalFindings: 0,
  bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
  lenses: [lensResult],
  findings: [],
};
const finishedLens = await finishLensReview(summary, "HIGH", repo.dir, BRANCH);
assert.deepEqual(
  finishedLens.summary.gateIntegrityEvents,
  [event],
  "the lens summary carries the event to its tool and handoff callers",
);

const reviewed = { ...base(), loopOutcome: "approved" as const, gateIntegrityEvents: [event] };
const adversarialWrite = await writeAdversarialLedgerEntry(reviewed, {
  workCwd: repo.dir,
  resolvedBranch: BRANCH,
  execFn,
});
assert.equal(
  adversarialWrite.recorded,
  true,
  `adversarial row: ${JSON.stringify(adversarialWrite)}`,
);
const adversarialRow = latest(repo.dir, "adversarial");
assert.equal(adversarialRow?.passed, false);
assert.equal(adversarialRow?.detail, "approved (gate-integrity)");
assert.deepEqual(adversarialRow?.gateIntegrityEvents, [event]);

const lensWrite = await writeLensLedgerEntry(
  "APPROVED",
  "HIGH",
  repo.dir,
  BRANCH,
  undefined,
  undefined,
  undefined,
  BRANCH,
  undefined,
  undefined,
  undefined,
  undefined,
  [event],
);
assert.equal(lensWrite.recorded, true, `lens row: ${JSON.stringify(lensWrite)}`);
const lensRow = latest(repo.dir, "lens");
assert.equal(lensRow?.passed, false);
assert.equal(lensRow?.detail, "APPROVED (gate-integrity)");
assert.deepEqual(lensRow?.gateIntegrityEvents, [event]);

rmSync(scratch, { recursive: true, force: true });
rmSync(path.dirname(repo.dir), { recursive: true, force: true });
console.log("reviewer ref-move integrity events (#2734): all groups passed");

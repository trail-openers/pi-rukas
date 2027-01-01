#!/usr/bin/env bun
/** Refused-call repetition: child-side counting, parent-side stop, and report. */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatBatchReport, formatSingleReport } from "../src/async-jobs-report.ts";
import { emptyRunningState } from "../src/progress.ts";
import {
  REFUSAL_LOOP_KILL_AT,
  REFUSAL_LOOP_STEER_AT,
  createRefusalLoopDetector,
} from "../src/refusal-loop-detector.ts";
import {
  appendRefusalLoopEntry,
  readRefusalLoopEntries,
  refusalLoopLogPath,
} from "../src/refusal-loop-log.ts";
import { wrapGuardRefusals } from "../src/refusal-loop-guard.ts";
import childGuards, { failClosedPi } from "../src/child-guards.ts";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";
import { capKillAttribution } from "../src/spawn-caps.ts";
import { armCapSession, declareKillFlags } from "../src/spawn-watchdog.ts";
import { classifyDispatchOutcome } from "../src/adversarial-classify.ts";
import { lensRetryAllowed } from "../src/lens-review-child-kill-cause.ts";
import { retryDecision } from "../src/dispatch-retry.ts";
import { failedLensRow } from "../src/lens-review-child-failure.ts";
import { isReviewIncomplete } from "../src/lens-review-incomplete.ts";
import { resolveKillCause } from "../src/spawn-kill-cause.ts";
import { FIXED_CAPS } from "../src/headless/caps.ts";
import { classifyFailureCause } from "../src/work-driver-failure-taxonomy.ts";
import type { DispatchResult } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}
function eq(actual: unknown, expected: unknown, message: string): void {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message} (got ${JSON.stringify(actual)})`);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-test-"));
const command = "gh pr merge 5 --squash";
const scenarioTmp = (name: string): string => {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

try {
  // Counts are per fingerprint for the child's whole life, not a streak.
  {
    const detector = createRefusalLoopDetector();
    let steers = 0;
    let kills = 0;
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      const event = detector.observe("bash", { command });
      if (event?.kind === "steer") steers++;
      if (event?.kind === "kill") kills++;
      detector.observe("bash", { command: `other-refusal-${i}` });
    }
    eq(steers, 1, `one steer at ${REFUSAL_LOOP_STEER_AT} identical refusals`);
    eq(kills, 1, `stop at ${REFUSAL_LOOP_KILL_AT} identical refusals despite interleaving`);
    assert(detector.killTriggered(), "the refusal detector records a sticky kill");
    assert(detector.steerTriggered(), "the refusal detector records its steer");
    assert(detector.counts().size >= 2, "counts remain separated by fingerprint");
    assert(detector.evidence()?.kind === "refusal", "kill evidence carries the refusal kind");
  }

  // All-distinct refusals and reordered argument keys.
  {
    const distinct = createRefusalLoopDetector();
    for (let i = 0; i < 20; i++) distinct.observe("bash", { command: `distinct-${i}` });
    assert(!distinct.killTriggered(), "all-distinct refused calls are not stopped");
    const normalised = createRefusalLoopDetector();
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      normalised.observe("bash", i % 2 ? { timeout: 1000, command } : { command, timeout: 1000 });
    }
    assert(normalised.killTriggered(), "object key order does not change the fingerprint");
    const stringNormalised = createRefusalLoopDetector();
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      stringNormalised.observe(
        "bash",
        JSON.stringify(i % 2 ? { timeout: 1000, command } : { command, timeout: 1000 }),
      );
    }
    assert(stringNormalised.killTriggered(), "JSON-string argument key order is normalised");
    const jsonCommand = createRefusalLoopDetector();
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      jsonCommand.observe("bash", JSON.stringify({ command }));
    }
    eq(jsonCommand.evidence()?.command, command, "JSON-string bash arguments report the command itself");
    for (const tool of ["write", "edit"] as const) {
      const distinctContent = createRefusalLoopDetector();
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
        distinctContent.observe(tool, { path: "/tmp/refusal-loop-content", content: `line${" ".repeat(i)}` });
      }
      assert(!distinctContent.killTriggered(), `${tool} content whitespace remains significant`);
    }
    const quoted = createRefusalLoopDetector();
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      quoted.observe("bash", { command: `printf '%s' "value ${" ".repeat(i)}end"` });
    }
    assert(!quoted.killTriggered(), "whitespace inside quoted arguments remains significant");
  }

  // Allowed and ordinary error results never enter the child-side refusal feed.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: scenarioTmp("allowed"),
      PI_ENSEMBLE_REFUSAL_LOOP_TMP: scenarioTmp("allowed"),
      PI_ENSEMBLE_ROLE: "ops",
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      const log = refusalLoopLogPath(process.env.PI_ENSEMBLE_CHILD_TMP!, process.pid)!;
      rmSync(log, { force: true });
      const fake = makeFakePi();
      const guarded = wrapGuardRefusals(fake as unknown as ExtensionAPI);
      guarded.on("tool_call", async (event) => {
        const input = event as { input?: { command?: string } };
        if (input.input?.command === command) return { block: true, reason: "refused" };
        return { block: false, isError: true };
      });
      const handler = fake.handlers.tool_call?.[0];
      for (let i = 0; i < 10; i++) {
        await handler?.({ toolName: "bash", input: { command: `allowed-${i}` } }, {});
      }
      eq(readRefusalLoopEntries(log).length, 0, "allowed calls are never counted");
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
        await handler?.({ toolName: "bash", input: { command: `allowed-between-${i}` } }, {});
        await handler?.({ toolName: "bash", input: { command } }, {});
      }
      eq(readRefusalLoopEntries(log).length, REFUSAL_LOOP_KILL_AT, "ops guard refusals are logged");
      eq(readRefusalLoopEntries(log).at(-1)?.count, REFUSAL_LOOP_KILL_AT, "the log carries the count");
    },
  );

  // The real trust-mode companion shares one counter across its guard hooks.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: scenarioTmp("guards"),
      PI_ENSEMBLE_REFUSAL_LOOP_TMP: scenarioTmp("guards"),
      PI_ENSEMBLE_ROLE: "ops",
      PI_ENSEMBLE_SUBAGENT_MODE: undefined,
      PI_ENSEMBLE_WRITE_ROOT: undefined,
      PI_ENSEMBLE_WRITE_REPO: undefined,
      PI_ENSEMBLE_WRITE_SCRATCH: undefined,
      PI_ENSEMBLE_WRITE_FENCE: undefined,
      PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
      PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
      PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      let log = refusalLoopLogPath(process.env.PI_ENSEMBLE_CHILD_TMP!, process.pid)!;
      rmSync(log, { force: true });
      const fake = makeFakePi();
      childGuards(fake as unknown as ExtensionAPI);
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) await dispatch(fake, "bash", command);
      eq(readRefusalLoopEntries(log).length, REFUSAL_LOOP_KILL_AT, "guard hooks do not multiply a refusal");
      eq(readRefusalLoopEntries(log).at(-1)?.count, REFUSAL_LOOP_KILL_AT, "the shared count reaches N once");

      process.env.PI_ENSEMBLE_CHILD_TMP = scenarioTmp("fail-closed");
      process.env.PI_ENSEMBLE_REFUSAL_LOOP_TMP = process.env.PI_ENSEMBLE_CHILD_TMP;
      log = refusalLoopLogPath(process.env.PI_ENSEMBLE_CHILD_TMP, process.pid)!;
      rmSync(log, { force: true });
      const throwing = makeFakePi();
      failClosedPi(throwing as unknown as ExtensionAPI).on("tool_call", async () => {
        throw new Error("guard boom");
      });
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) await dispatch(throwing, "bash", command);
      eq(readRefusalLoopEntries(log).length, REFUSAL_LOOP_KILL_AT, "fail-closed throw-to-block refusals are counted");
    },
  );

  // Strict permission denials use the same child-side counter.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: scenarioTmp("strict"),
      PI_ENSEMBLE_REFUSAL_LOOP_TMP: scenarioTmp("strict"),
      PI_ENSEMBLE_ROLE: "project-manager",
      PI_ENSEMBLE_SUBAGENT_MODE: "1",
      PI_ENSEMBLE_TRUST_MODE: undefined,
      PI_ENSEMBLE_SANDBOX_MODE: undefined,
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      const log = refusalLoopLogPath(process.env.PI_ENSEMBLE_CHILD_TMP!, process.pid)!;
      rmSync(log, { force: true });
      const fake = makeFakePi();
      registerSubagentGuard(fake as unknown as ExtensionAPI);
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) await dispatch(fake, "write", "x");
      eq(readRefusalLoopEntries(log).length, REFUSAL_LOOP_KILL_AT, "strict permission refusals are counted");
      eq(readRefusalLoopEntries(log).at(-1)?.count, REFUSAL_LOOP_KILL_AT, "strict refusal count reaches N");
    },
  );

  // Both inherited switches and the dedicated switch restore the old behaviour.
  for (const key of ["PI_ENSEMBLE_DISPATCH_CAPS", "PI_ENSEMBLE_LOOP_DETECTOR", "PI_ENSEMBLE_REFUSAL_LOOP"]) {
    await withEnv(
      {
        PI_ENSEMBLE_DISPATCH_CAPS: key === "PI_ENSEMBLE_DISPATCH_CAPS" ? "0" : undefined,
        PI_ENSEMBLE_LOOP_DETECTOR: key === "PI_ENSEMBLE_LOOP_DETECTOR" ? "0" : undefined,
        PI_ENSEMBLE_REFUSAL_LOOP: key === "PI_ENSEMBLE_REFUSAL_LOOP" ? "0" : undefined,
      },
      async () => {
        const detector = createRefusalLoopDetector();
        for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) detector.observe("bash", { command });
        assert(!detector.killTriggered(), `${key}=0 disables refusal counting`);
      },
    );
  }

  // The parent stops an ops child at N, steers once at 3, and reports evidence.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: scenarioTmp("parent"),
      PI_ENSEMBLE_REFUSAL_LOOP_TMP: scenarioTmp("parent"),
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      const log = refusalLoopLogPath(process.env.PI_ENSEMBLE_CHILD_TMP!, process.pid)!;
      rmSync(log, { force: true });
      const signals: string[] = [];
      const child = {
        pid: process.pid,
        kill: (signal: string) => signals.push(signal),
        on: () => undefined,
        stdin: { write: () => true },
      } as never;
      const steers: Array<{ message: string; source: string }> = [];
      const caps = armCapSession(child, declareKillFlags(), {
        role: "ops",
        childTmp: process.env.PI_ENSEMBLE_CHILD_TMP,
        onSteer: (message, source) => steers.push({ message, source }),
        runningState: emptyRunningState("ops"),
      });
      for (let i = 1; i <= REFUSAL_LOOP_STEER_AT; i++) {
        appendRefusalLoopEntry(log, { tool: "bash", fingerprint: "fp", count: i, command });
      }
      caps.refusalLoopPoll?.();
      eq(steers.map((s) => s.source), ["driver-refusal-loop"], "the third refusal steers once");
      assert(!caps.refusalLoopKilled?.(), "the third refusal does not stop before N");
      for (let i = REFUSAL_LOOP_STEER_AT + 1; i <= REFUSAL_LOOP_KILL_AT; i++) {
        appendRefusalLoopEntry(log, { tool: "bash", fingerprint: "fp", count: i, command });
      }
      caps.refusalLoopPoll?.();
      assert(caps.refusalLoopKilled?.() === true, "the parent stops the ops child at N");
      eq(caps.loopEvidence()?.kind, "refusal", "the cap session exposes refusal evidence");
      eq(signals, ["SIGTERM"], "the refusal stop uses the normal child kill");
      eq(caps.killCause(), "refusal-loop", "the stop has its named cause");
      const result = { role: "ops", ok: false, text: "child narrative", toolUses: [], ms: 1, exitCode: 143 } as DispatchResult;
      capKillAttribution(caps, { role: "ops" }, 0, () => {}, result);
      const report = formatSingleReport("refusal-test", "ops", result);
      assert(report.includes("refusal-loop") && report.includes(command), "the report names cause and command");
      assert(!report.includes("finished") && !report.includes("child narrative"), "the report is not a normal child completion");
      eq(
        classifyFailureCause({ kind: "dispatch-failed", killCause: "refusal-loop" }),
        { cause: "self-killed:refusal-loop", shouldRetry: false, maxRetries: 0 },
        "the refusal cap spends no retry budget",
      );
      assert(!classifyDispatchOutcome(result).shouldRetry, "adversarial retry does not spend its budget");
      assert(!lensRetryAllowed(result), "lens retry does not spend another attempt");
      eq(retryDecision(result).retry, false, "provider backoff does not retry a refusal loop");
      eq(retryDecision({ ...result, ok: true }).retry, false, "a stale ok flag cannot hide the cap");
      const batch = formatBatchReport({
        batchLabel: "refusal-batch",
        batchId: "refusal-batch",
        startedAt: 0,
        members: [{ jobId: "refusal-job", label: "ops", result }],
      });
      assert(batch.includes("refusal-loop") && !batch.includes("Continue the workflow"), "batch output cannot hide the cap");
      const row = failedLensRow({
        lens: "security",
        result,
        attempts: 1,
        findings: [],
        startMs: 0,
        boundMs: undefined,
      });
      assert(row.blocked && isReviewIncomplete([row]), "a refusal-loop lens is not a completed review");
      const rowWithFinding = failedLensRow({
        lens: "security",
        result,
        attempts: 1,
        findings: [{ severity: "HIGH", path: "x", title: "kept finding", lens: "security" }],
        startMs: 0,
        boundMs: undefined,
      });
      assert(
        rowWithFinding.blocked && isReviewIncomplete([rowWithFinding]),
        "a refusal-loop lens stays incomplete even when it filed findings",
      );
      eq(
        resolveKillCause({
          loopKilled: false,
          refusalLoopKilled: true,
          inactivityKilled: false,
          toolInactivityKilled: false,
          timedOut: false,
          tokenBudgetKilled: false,
          aborted: false,
        }),
        "refusal-loop",
        "kill-cause priority names refusal-loop after loop",
      );
      assert(FIXED_CAPS.includes("refusal-loop"), "headless cap vocabulary includes refusal-loop");
      caps.cleanup();
    },
  );

  // The monitor also fires without another stdout event; poll rather than sleep.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: scenarioTmp("timer"),
      PI_ENSEMBLE_REFUSAL_LOOP_TMP: scenarioTmp("timer"),
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
    },
    async () => {
      const log = refusalLoopLogPath(process.env.PI_ENSEMBLE_CHILD_TMP!, process.pid)!;
      rmSync(log, { force: true });
      const signals: string[] = [];
      const child = {
        pid: process.pid,
        kill: (signal: string) => signals.push(signal),
        on: () => undefined,
        stdin: { write: () => true },
      } as never;
      const caps = armCapSession(child, declareKillFlags(), {
        role: "ops",
        childTmp: process.env.PI_ENSEMBLE_CHILD_TMP,
        runningState: emptyRunningState("ops"),
      });
      for (let i = 1; i <= REFUSAL_LOOP_KILL_AT; i++) {
        appendRefusalLoopEntry(log, { tool: "bash", fingerprint: "fp", count: i, command });
      }
      const deadline = Date.now() + 5000;
      while (!caps.refusalLoopKilled?.() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert(caps.refusalLoopKilled?.() === true, "the timer stops a child with no further stdout");
      eq(signals, ["SIGTERM"], "the timer uses the normal child kill");
      caps.cleanup();
    },
  );

  // A process that has already exited is not signalled or marked killed.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: scenarioTmp("exited"),
      PI_ENSEMBLE_REFUSAL_LOOP_TMP: scenarioTmp("exited"),
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
    },
    async () => {
      const log = refusalLoopLogPath(process.env.PI_ENSEMBLE_CHILD_TMP!, process.pid)!;
      rmSync(log, { force: true });
      const signals: string[] = [];
      const child = {
        pid: process.pid,
        exitCode: 0,
        kill: (signal: string) => signals.push(signal),
        on: () => undefined,
        stdin: { write: () => true },
      } as never;
      const caps = armCapSession(child, declareKillFlags(), {
        role: "ops",
        childTmp: process.env.PI_ENSEMBLE_CHILD_TMP,
        runningState: emptyRunningState("ops"),
      });
      appendRefusalLoopEntry(log, { tool: "bash", fingerprint: "fp", count: REFUSAL_LOOP_KILL_AT, command });
      caps.refusalLoopPollFinal?.();
      assert(!caps.refusalLoopKilled?.(), "a final drain does not mark an exited child as killed");
      eq(caps.killCause(), undefined, "an exited child keeps its normal outcome");
      eq(caps.refusalLoopEvidence?.(), undefined, "a final drain does not invent cap evidence");
      eq(signals, [], "an exited child receives no refusal-loop signal");
      caps.cleanup();
    },
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

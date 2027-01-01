#!/usr/bin/env bun
/** Refused-call repetition: child-side counting, parent-side cap kill, report. */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatBatchReport, formatSingleReport } from "../src/async-jobs-report.ts";
import { capKillAttribution } from "../src/spawn-caps.ts";
import { emptyRunningState } from "../src/progress.ts";
import { armCapSession, declareKillFlags } from "../src/spawn-watchdog.ts";
import { classifyDispatchOutcome } from "../src/adversarial-classify.ts";
import { classifyFailureCause } from "../src/work-driver-failure-taxonomy.ts";
import { lensRetryAllowed } from "../src/lens-review-child-kill-cause.ts";
import { retryDecision } from "../src/dispatch-retry.ts";
import { capKillSummary } from "../src/lens-review-capkill.ts";
import { failedLensRow } from "../src/lens-review-child-failure.ts";
import { isReviewIncomplete } from "../src/lens-review-incomplete.ts";
import { resolveKillCause } from "../src/spawn-kill-cause.ts";
import { FIXED_CAPS } from "../src/headless/caps.ts";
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
const fingerprint = `bash {"command":"${command}"}`;

try {
  // Per-fingerprint counts survive other refused calls; allowed calls never enter this feed.
  {
    const detector = createRefusalLoopDetector();
    let steer = 0;
    let kill = 0;
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      const event = detector.observe("bash", { command });
      if (event?.kind === "steer") steer++;
      if (event?.kind === "kill") kill++;
      detector.observe("bash", { command: `distinct-${i}` });
      detector.observe("read", { path: `allowed-${i}` });
    }
    eq(steer, 1, `one steer at ${REFUSAL_LOOP_STEER_AT} identical refusals`);
    eq(kill, 1, `stop at ${REFUSAL_LOOP_KILL_AT} identical refusals despite interleaving`);
    assert(detector.killTriggered(), "refusal detector records a sticky kill");
  }

  // Distinct refused fingerprints never accumulate into a stop.
  {
    const detector = createRefusalLoopDetector();
    for (let i = 0; i < 20; i++) detector.observe("bash", { command: `distinct-${i}` });
    assert(!detector.killTriggered(), "distinct refused calls are not stopped");
  }

  // Normalisation is structural, not object-literal order dependent.
  {
    const detector = createRefusalLoopDetector();
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      detector.observe(
        "bash",
        i % 2 === 0 ? { command, timeout: 1000 } : { timeout: 1000, command },
      );
    }
    assert(detector.killTriggered(), "reordered argument keys have one normalised fingerprint");
  }

  // Cyclic objects remain distinguishable by their command instead of collapsing to String(object).
  {
    const detector = createRefusalLoopDetector();
    const makeArgs = (value: string) => {
      const args: { command: string; self?: unknown } = { command: value };
      args.self = args;
      return args;
    };
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      detector.observe("bash", makeArgs(`cyclic-distinct-${i}`));
    }
    assert(!detector.killTriggered(), "distinct cyclic arguments keep distinct fingerprints");
  }

  // The guard wrapper counts only actual guard blocks, including for ops, and never allowed calls.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: tmp,
      PI_ENSEMBLE_ROLE: "ops",
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
    },
    async () => {
      const fake = makeFakePi();
      const guarded = wrapGuardRefusals(fake as unknown as ExtensionAPI);
      guarded.on("tool_call", async (event) => {
        const input = event as { input?: { command?: string } };
        if (input.input?.command === command) return { block: true, reason: "refused" };
        return input.input?.command?.startsWith("error-")
          ? { block: false, isError: true }
          : undefined;
      });
      const handler = fake.handlers.tool_call?.[0];
      assert(handler !== undefined, "guard wrapper installs the observed tool_call handler");
      for (let i = 0; i < 10; i++) {
        await handler?.(
          { toolName: "bash", input: { command: i % 2 ? `error-${i}` : `allowed-${i}` } },
          {},
        );
      }
      const log = refusalLoopLogPath(tmp, process.pid);
      assert(log !== undefined, "child refusal log has a per-child path");
      eq(readRefusalLoopEntries(log!).length, 0, "allowed calls are never counted");
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
        await handler?.({ toolName: "bash", input: { command } }, {});
      }
      const lines = readFileSync(log!).toString().trim().split("\n");
      eq(lines.length, REFUSAL_LOOP_KILL_AT, "ops-role guard refusals are logged");
      eq(JSON.parse(lines.at(-1)!).count, REFUSAL_LOOP_KILL_AT, "log carries the per-fingerprint count");
    },
  );

  // The real trust-mode companion counts one refusal per call, not once per hook.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: tmp,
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
      rmSync(refusalLoopLogPath(tmp, process.pid)!, { force: true });
      const fake = makeFakePi();
      childGuards(fake as unknown as ExtensionAPI);
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
        await dispatch(fake, "bash", command);
      }
      const entries = readRefusalLoopEntries(refusalLoopLogPath(tmp, process.pid)!);
      eq(entries.length, REFUSAL_LOOP_KILL_AT, "trust-mode guard hooks share one per-child counter");
      eq(entries.at(-1)?.count, REFUSAL_LOOP_KILL_AT, "trust-mode refusal count reaches N once");

      rmSync(refusalLoopLogPath(tmp, process.pid)!, { force: true });
      const throwing = makeFakePi();
      failClosedPi(throwing as unknown as ExtensionAPI).on("tool_call", async () => {
        throw new Error("guard boom");
      });
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
        await dispatch(throwing, "bash", command);
      }
      eq(
        readRefusalLoopEntries(refusalLoopLogPath(tmp, process.pid)!).length,
        REFUSAL_LOOP_KILL_AT,
        "fail-closed throw-to-block refusals are counted",
      );
    },
  );

  // Strict-mode permission denials use the same child-side counter.
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: tmp,
      PI_ENSEMBLE_ROLE: "project-manager",
      PI_ENSEMBLE_SUBAGENT_MODE: "1",
      PI_ENSEMBLE_TRUST_MODE: undefined,
      PI_ENSEMBLE_SANDBOX_MODE: undefined,
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      rmSync(refusalLoopLogPath(tmp, process.pid)!, { force: true });
      const fake = makeFakePi();
      registerSubagentGuard(fake as unknown as ExtensionAPI);
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
        await dispatch(fake, "write", "x");
      }
      const entries = readRefusalLoopEntries(refusalLoopLogPath(tmp, process.pid)!);
      eq(entries.length, REFUSAL_LOOP_KILL_AT, "strict permission refusals are counted");
      eq(entries.at(-1)?.count, REFUSAL_LOOP_KILL_AT, "strict permission refusal count reaches N");
    },
  );

  // Both inherited cap switches and the new switch restore the old behaviour.
  await withEnv(
    {
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: "0",
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      const detector = createRefusalLoopDetector();
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) detector.observe("bash", { command });
      assert(!detector.killTriggered(), "PI_ENSEMBLE_DISPATCH_CAPS=0 disables refusal counting");
    },
  );
  await withEnv(
    {
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: "0",
    },
    async () => {
      const detector = createRefusalLoopDetector();
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) detector.observe("bash", { command });
      assert(!detector.killTriggered(), "PI_ENSEMBLE_LOOP_DETECTOR=0 disables refusal counting");
    },
  );

  // The switch restores the old behaviour, and the parent monitor kills an ops child with evidence.
  await withEnv(
    {
      PI_ENSEMBLE_REFUSAL_LOOP: "0",
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      const detector = createRefusalLoopDetector();
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) detector.observe("bash", { command });
      assert(!detector.killTriggered(), "PI_ENSEMBLE_REFUSAL_LOOP=0 restores the previous behavior");
      rmSync(refusalLoopLogPath(tmp, process.pid)!, { force: true });
      const signals: string[] = [];
      const child = {
        pid: process.pid,
        kill: (signal: string) => signals.push(signal),
        on: () => undefined,
        stdin: { write: () => true },
      } as never;
      const caps = armCapSession(child, declareKillFlags(), {
        role: "ops",
        childTmp: tmp,
        runningState: emptyRunningState("ops"),
      });
      appendRefusalLoopEntry(refusalLoopLogPath(tmp, process.pid)!, {
        tool: "bash",
        fingerprint,
        count: REFUSAL_LOOP_KILL_AT,
        command,
      });
      caps.refusalLoopPoll?.();
      assert(!caps.refusalLoopKilled?.(), "switch off also disables the parent stop");
      eq(signals, [], "switch off sends no kill signal");
      caps.cleanup();
    },
  );

  await withEnv(
    {
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
    },
    async () => {
      rmSync(refusalLoopLogPath(tmp, process.pid)!, { force: true });
      const signals: string[] = [];
      const child = {
        pid: process.pid,
        kill: (signal: string) => signals.push(signal),
        on: () => undefined,
        stdin: { write: () => true },
      } as never;
      const steers: Array<{ message: string; source: string }> = [];
      const flags = declareKillFlags();
      const caps = armCapSession(child, flags, {
        role: "ops",
        childTmp: tmp,
        onSteer: (message, source) => steers.push({ message, source }),
        runningState: emptyRunningState("ops"),
      });
      const log = refusalLoopLogPath(tmp, process.pid)!;
      for (let i = 1; i <= REFUSAL_LOOP_STEER_AT; i++) {
        appendRefusalLoopEntry(log, {
          tool: "bash",
          fingerprint,
          count: i,
          command,
        });
      }
      caps.refusalLoopPoll?.();
      eq(steers.map((s) => s.source), ["driver-refusal-loop"], "third refusal steers once with its named source");
      assert(!caps.refusalLoopKilled?.(), "third refusal does not stop before N");
      eq(signals, [], "no kill signal before N");
      for (let i = REFUSAL_LOOP_STEER_AT + 1; i <= REFUSAL_LOOP_KILL_AT; i++) {
        appendRefusalLoopEntry(log, { tool: "bash", fingerprint, count: i, command });
      }
      caps.refusalLoopPoll?.();
      assert(caps.refusalLoopKilled?.() === true, "parent stops the ops child at N");
      eq(signals, ["SIGTERM"], "refusal-loop stop uses the normal child kill");
      eq(caps.killCause(), "refusal-loop", "ops refusal loop has its named cap cause");
      const result = {
        role: "ops",
        ok: false,
        text: "child narrative",
        toolUses: [],
        ms: 1,
        exitCode: 143,
      } as DispatchResult;
      capKillAttribution(caps, { role: "ops" }, 0, () => {}, result);
      eq(result.killCause, "refusal-loop", "attribution preserves the refusal-loop cause");
      const report = formatSingleReport("refusal-test", "ops", result);
      assert(report.includes("refusal-loop"), "dispatch report names refusal-loop");
      assert(report.includes(command), "dispatch report names the repeated command");
      assert(!report.includes("finished"), "refusal-loop dispatch is not a normal completion");
      assert(!report.includes("child narrative"), "single report uses harness evidence, not child narrative");
      const taxonomy = classifyFailureCause({ kind: "dispatch-failed", killCause: "refusal-loop" });
      eq(taxonomy, { cause: "self-killed:refusal-loop", shouldRetry: false, maxRetries: 0 }, "refusal loop is a no-retry cap");
      eq(classifyDispatchOutcome(result).shouldRetry, false, "adversarial retry budget is not spent");
      assert(!lensRetryAllowed(result), "lens retry loop does not spend another attempt");
      eq(retryDecision(result).retry, false, "provider backoff does not retry a refusal loop");
      eq(
        retryDecision({ ...result, ok: true }).retry,
        false,
        "a cap cause is not hidden by a stale ok flag",
      );
      caps.cleanup();
    },
  );

  // A process that has already exited is never signalled, even if its log reaches N.
  await withEnv(
    {
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      rmSync(refusalLoopLogPath(tmp, process.pid)!, { force: true });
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
        childTmp: tmp,
        runningState: emptyRunningState("ops"),
      });
      appendRefusalLoopEntry(refusalLoopLogPath(tmp, process.pid)!, {
        tool: "bash",
        fingerprint,
        count: REFUSAL_LOOP_KILL_AT,
        command,
      });
      caps.refusalLoopPoll?.();
      assert(!caps.refusalLoopKilled?.(), "an exited child is not marked killed");
      eq(signals, [], "an exited child receives no refusal-loop signal");
      caps.cleanup();
    },
  );

  // Batch output cannot hide a refusal-loop behind its normal continuation footer.
  {
    const result: DispatchResult = {
      role: "ops",
      ok: true,
      text: "Task complete; merge refused: secret reason",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      killCause: "refusal-loop",
      loopEvidence: { tool: "bash", count: REFUSAL_LOOP_KILL_AT, kind: "refusal", command },
    };
    const report = formatBatchReport({
      batchLabel: "refusal-batch",
      batchId: "refusal-batch",
      startedAt: 0,
      members: [{ jobId: "refusal-job", label: "ops", result }],
    });
    assert(report.includes("refusal-loop"), "batch report names refusal-loop");
    assert(!report.includes("finished"), "batch refusal headline is not a normal completion");
    assert(!report.includes("Continue the workflow"), "batch refusal is not a normal completion");
    assert(!report.includes("Task complete"), "batch refusal does not trust the child's completion narrative");
    assert(!report.includes("secret reason"), "batch refusal does not print the guard's reason");
    assert(FIXED_CAPS.includes("refusal-loop"), "headless cap vocabulary includes refusal-loop");
  }

  // A refusal-loop stop cannot be laundered into a reviewed lens by child prose.
  {
    const row = failedLensRow({
      lens: "security",
      result: {
        role: "code-review-specialist",
        ok: false,
        text: "Task complete",
        toolUses: [],
        ms: 1,
        exitCode: 143,
        killCause: "refusal-loop",
        loopEvidence: { tool: "bash", count: REFUSAL_LOOP_KILL_AT, kind: "refusal", command },
      },
      attempts: 1,
      findings: [],
      startMs: 0,
      boundMs: undefined,
    });
    assert(row.blocked, "refusal-loop narrative does not mark a lens reviewed");
    assert(isReviewIncomplete([row]), "refusal-loop lens keeps the review incomplete");
  }

  // Report evidence is terminal-safe and clipped to the specified bound.
  {
    const result = {
      role: "developer",
      ok: true,
      text: "",
      toolUses: [],
      ms: 1,
      exitCode: 143,
      killCause: "refusal-loop",
      loopEvidence: {
        tool: "bash",
        count: 5,
        kind: "refusal",
        command: `\u001b[31m${"x".repeat(200)}`,
      },
    } as DispatchResult;
    const report = formatSingleReport("clip-test", "developer", result);
    assert(!report.includes("\u001b"), "report strips ANSI from the repeated command");
    assert(report.includes("refusal-loop"), "clipped report still names the cause");
    assert(!report.includes("Continue the workflow"), "a stale ok flag cannot make the report normal");
    const summary = capKillSummary([
      { killCause: "refusal-loop", loopEvidence: result.loopEvidence } as never,
    ]);
    eq(summary.capKill, "refusal-loop", "lens cap summary preserves refusal-loop");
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
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

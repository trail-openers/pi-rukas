#!/usr/bin/env bun
/** Refused-call repetition: child-side guard evidence, parent stop, and report. */

import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatSingleReport } from "../src/async-jobs-report.ts";
import { classifyDispatchOutcome } from "../src/adversarial-classify.ts";
import { capKillSummary } from "../src/lens-review-capkill.ts";
import { lensRetryAllowed } from "../src/lens-review-child-kill-cause.ts";
import childGuards from "../src/child-guards.ts";
import {
  REFUSAL_LOOP_COMMAND_CHARS,
  REFUSAL_LOOP_KILL_AT,
  REFUSAL_LOOP_STEER_AT,
  clipRefusalCommand,
  createRefusalLoopCounter,
  refusalLoopEnabled,
  refusalLoopLogPath,
  withRefusalLoopCounter,
} from "../src/refusal-loop.ts";
import { registerSubagentGuard } from "../src/permission-subagent-guard.ts";
import {
  applyRefusalLoopAttribution,
  capKillAttribution,
  createCapSession,
} from "../src/spawn-caps.ts";
import { createRefusalLoopParent } from "../src/spawn-refusal-loop.ts";
import { resolveKillCause } from "../src/spawn-kill-cause.ts";
import type { DispatchResult } from "../src/types.ts";
import {
  failureCauseReason,
  failureCauseReasonForClass,
} from "../src/work-driver-failure-reason.ts";
import { classifyFailureCause } from "../src/work-driver-failure-taxonomy.ts";
import { withEnv } from "./lib/env-scope.ts";
import { dispatch as dispatchLoaded, makeFakePi } from "./test-child-guards-helpers.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}
function equal(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) assert(true, message);
  else {
    console.error(`  expected: ${e}\n  actual:   ${a}`);
    assert(false, message);
  }
}

type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;
function fakePi(handlers: Handler[]): ExtensionAPI {
  const api = {
    on(event: string, handler: Handler) {
      if (event === "tool_call") handlers.push(handler);
    },
  };
  return api as unknown as ExtensionAPI;
}
async function dispatch(handlers: Handler[], command: string, nested = false): Promise<unknown> {
  const event = {
    toolName: "bash",
    input: { command },
    ...(nested ? { parentToolCallId: "codemode-call" } : {}),
  };
  // Pi runs tool_call hooks serially and stops at the first block.
  for (const handler of handlers) {
    const result = await handler(event, {});
    if ((result as { block?: boolean } | undefined)?.block === true) return result;
  }
  return undefined;
}
function fakeChild(): { killed: string[]; kill: (signal: string) => void } {
  const killed: string[] = [];
  return { killed, kill: (signal) => killed.push(signal) };
}
function sessionOpts(role: string, child: unknown, logDir: string) {
  return {
    role,
    child: child as never,
    totalTokens: () => 0,
    timedOut: () => false,
    inactivityKilled: () => false,
    toolInactivityKilled: () => false,
    aborted: () => false,
    capKillGraceMs: 0,
    childExited: () => false,
    refusalLoopLogDir: logDir,
  };
}

const command = "gh pr merge 5 --squash";
const other = "gh pr merge 6 --squash";

// The pure counter is per fingerprint, not a consecutive streak. Allowed
// calls are explicit no-ops and never enter the map.
{
  const counter = createRefusalLoopCounter();
  const events = [];
  for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
    if (i === 1) counter.observe("bash", { command: "git status" }, false);
    if (i === 2) counter.observe("bash", { command: other });
    const event = counter.observe("bash", { command });
    if (event) events.push(event);
  }
  equal(
    events.map((event) => [event.kind, event.count]),
    [
      ["steer", REFUSAL_LOOP_STEER_AT],
      ["kill", REFUSAL_LOOP_KILL_AT],
    ],
    "same refused command accumulates across other refused and allowed calls",
  );
  assert(counter.evidence()?.command === command, "evidence retains the repeated command");
}

// Object key order is normalised before the shared fingerprint is computed.
{
  const counter = createRefusalLoopCounter();
  for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
    counter.observe("bash", i % 2 === 0 ? { command, timeout: 1 } : { timeout: 1, command });
  }
  assert(counter.evidence()?.count === REFUSAL_LOOP_KILL_AT, "normalised arguments ignore object key order");
}

// Distinct refused commands never reach the stop threshold on their own.
{
  const counter = createRefusalLoopCounter();
  for (let i = 0; i < 12; i++) counter.observe("bash", { command: `gh pr view ${i}` });
  assert(counter.evidence() === undefined, "all-distinct refusals do not stop a child");
}

// The real child guard wrapper counts only block results, including nested
// codemode calls, and writes one guard-tagged record per refusal.
const dir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-test-"));
try {
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: dir,
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      const handlers: Handler[] = [
        async (_event) => undefined, // allowed call
        async (event) => {
          const input = (event as { input?: { command?: string } }).input;
          if (input?.command === command || input?.command === other) {
            return { block: true, reason: "guard refused" };
          }
          return undefined;
        },
        async (event) => {
          const input = (event as { input?: { command?: string } }).input;
          return input?.command === "git status" ? { isError: true } : undefined;
        },
      ];
      const registered: Handler[] = [];
      const wrapped = withRefusalLoopCounter(fakePi(registered));
      for (const handler of handlers) wrapped.on("tool_call", handler);
      // The wrapper registers its wrapped handlers on the underlying fake.
      const wrappedHandlers = registered;
      for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
        await dispatch(wrappedHandlers, "git status", true);
        if (i === 0) await dispatch(wrappedHandlers, other);
        await dispatch(wrappedHandlers, command, true);
      }
      const log = readFileSync(path.join(dir, "refusal-loop.jsonl"), "utf8");
      const entries = log.trim().split("\n").map((line) => JSON.parse(line));
      equal(
        entries.filter((entry) => entry.command === command).map((entry) => entry.count),
        [1, 2, 3, 4, 5],
        "guard wrapper logs each identical refusal once, including nested calls",
      );
      equal(
        entries.filter((entry) => entry.command === other).length,
        1,
        "a different refused command has its own lifetime count",
      );
      assert(entries.every((entry) => entry.command !== "git status"), "allowed error results are never counted");

      const child = fakeChild();
      const steers: Array<{ message: string; source: string }> = [];
      const session = createCapSession({
        ...sessionOpts("ops", child, dir),
        onSteer: (message, source) => steers.push({ message, source }),
      });
      session.pollRefusalLoop?.();
      assert(child.killed.length === 1, "ops child is stopped at the refusal threshold");
      equal(steers.map((steer) => steer.source), ["driver-refusal-loop"], "refusal steer has its own source");
      assert(session.killCause() === "refusal-loop", "parent names refusal-loop for ops");
      assert(session.refusalLoopEvidence?.().command === command, "parent evidence names the command");
      session.cleanup();
    },
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// The companion's real registration path counts one refusal per call, not
// once per guard hook, and leaves the older ops loop exemption untouched.
{
  const integrationDir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-loaded-"));
  try {
    await withEnv(
      {
        PI_ENSEMBLE_CHILD_TMP: integrationDir,
        PI_ENSEMBLE_ROLE: "ops",
        PI_ENSEMBLE_SUBAGENT_MODE: undefined,
        PI_ENSEMBLE_WRITE_ROOT: undefined,
        PI_ENSEMBLE_WRITE_REPO: undefined,
        PI_ENSEMBLE_WRITE_SCRATCH: undefined,
        PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
        PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
        PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
      },
      async () => {
        const fake = makeFakePi();
        childGuards(fake as unknown as ExtensionAPI);
        const child = fakeChild();
        const session = createCapSession(sessionOpts("ops", child, integrationDir));
        for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
          await dispatchLoaded(fake, "bash", "git reset --hard");
          await dispatchLoaded(fake, "bash", "git status --porcelain");
          session.pollRefusalLoop?.();
          if (i < REFUSAL_LOOP_KILL_AT - 1) {
            assert(child.killed.length === 0, `loaded guard does not stop before N (call ${i + 1})`);
          }
        }
        assert(child.killed.length === 1, "loaded child guards stop an ops refusal loop");
        assert(session.killCause() === "refusal-loop", "loaded guard evidence reaches the parent");
        const result: DispatchResult = {
          role: "ops",
          ok: true,
          text: "",
          toolUses: [],
          ms: 1,
          exitCode: 0,
        };
        const stderr: string[] = [];
        capKillAttribution(session, { role: "ops" }, 0, (line) => stderr.push(line), result);
        assert(result.killCause === "refusal-loop", "cap attribution stamps refusal-loop");
        assert(result.refusalLoopEvidence?.command === "git reset --hard", "cap attribution carries command evidence");
        assert(stderr.some((line) => line.includes("refusal-loop")), "cap attribution names the cause on stderr");
        const boundResult: DispatchResult = { ...result, killCause: "child-bound", ok: false };
        applyRefusalLoopAttribution(session, () => {}, boundResult);
        assert(boundResult.killCause === "refusal-loop", "refusal cap is applied after the child bound");
        const loopResult: DispatchResult = { ...result, killCause: "loop", ok: false };
        applyRefusalLoopAttribution(session, () => {}, loopResult);
        assert(loopResult.killCause === "loop", "the older loop cause keeps priority");
        session.cleanup();
      },
    );
  } finally {
    rmSync(integrationDir, { recursive: true, force: true });
  }
}

// The strict-mode entry point uses the same counter wrapper, so trust and
// strict children do not fragment the refusal count.
{
  const strictDir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-strict-"));
  try {
    await withEnv(
      {
        PI_ENSEMBLE_CHILD_TMP: strictDir,
        PI_ENSEMBLE_ROLE: "ops",
        PI_ENSEMBLE_SUBAGENT_MODE: "1",
        PI_ENSEMBLE_TRUST_MODE: "1",
        PI_ENSEMBLE_WRITE_ROOT: undefined,
        PI_ENSEMBLE_WRITE_REPO: undefined,
        PI_ENSEMBLE_WRITE_SCRATCH: undefined,
        PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
      },
      async () => {
        const fake = makeFakePi();
        registerSubagentGuard(fake as unknown as ExtensionAPI);
        const child = fakeChild();
        const session = createCapSession(sessionOpts("ops", child, strictDir));
        for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
          await dispatchLoaded(fake, "bash", "git reset --hard");
          session.pollRefusalLoop?.();
        }
        assert(child.killed.length === 1, "strict child guards stop at the same threshold");
        assert(session.killCause() === "refusal-loop", "strict guard evidence reaches the parent");
        session.cleanup();
      },
    );
  } finally {
    rmSync(strictDir, { recursive: true, force: true });
  }
}

// Codemode workers can each start their local count at one. The parent counts
// records per fingerprint, so worker-local counters cannot fragment the cap.
{
  const workerDir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-workers-"));
  try {
    const child = fakeChild();
    const parent = createRefusalLoopParent({
      logDir: workerDir,
      childExited: () => false,
      kill: () => child.kill("SIGTERM"),
      pollMs: 0,
    });
    for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
      appendFileSync(
        refusalLoopLogPath(workerDir),
        `${JSON.stringify({ tool: "bash", fingerprint: "bash fp", count: 1 })}\n`,
      );
    }
    parent.poll();
    assert(child.killed.length === 1, "worker-local counts still stop at five refusal records");
    parent.cleanup();
  } finally {
    rmSync(workerDir, { recursive: true, force: true });
  }
}

// Both inherited switches and the refusal-specific switch restore inertness.
for (const key of [
  "PI_ENSEMBLE_REFUSAL_LOOP",
  "PI_ENSEMBLE_DISPATCH_CAPS",
  "PI_ENSEMBLE_LOOP_DETECTOR",
] as const) {
  await withEnv({ [key]: "0" }, async () => {
    assert(!refusalLoopEnabled(), `${key}=0 disables the refusal counter`);
  });
}

// The switches are behavioural, not just a predicate: no steer, log-driven
// kill, or named cause is produced when one of them is off.
for (const key of [
  "PI_ENSEMBLE_REFUSAL_LOOP",
  "PI_ENSEMBLE_DISPATCH_CAPS",
  "PI_ENSEMBLE_LOOP_DETECTOR",
] as const) {
  const inertDir = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-inert-"));
  try {
    await withEnv(
      {
        PI_ENSEMBLE_CHILD_TMP: inertDir,
        PI_ENSEMBLE_REFUSAL_LOOP: key === "PI_ENSEMBLE_REFUSAL_LOOP" ? "0" : undefined,
        PI_ENSEMBLE_DISPATCH_CAPS: key === "PI_ENSEMBLE_DISPATCH_CAPS" ? "0" : undefined,
        PI_ENSEMBLE_LOOP_DETECTOR: key === "PI_ENSEMBLE_LOOP_DETECTOR" ? "0" : undefined,
      },
      async () => {
        const handlers: Handler[] = [];
        const wrapped = withRefusalLoopCounter(fakePi(handlers));
        wrapped.on("tool_call", async () => ({ block: true, reason: "refused" }));
        const child = fakeChild();
        const session = createCapSession(sessionOpts("ops", child, inertDir));
        for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) await dispatch(handlers, command);
        session.pollRefusalLoop?.();
        assert(child.killed.length === 0 && session.killCause() === undefined, `${key}=0 restores prior behavior`);
        session.cleanup();
      },
    );
  } finally {
    rmSync(inertDir, { recursive: true, force: true });
  }
}

// Report evidence is terminal-safe and bounded even for hostile command text.
{
  const clipped = clipRefusalCommand(`git ${"x".repeat(200)}\n\u001b[31mred`);
  assert(clipped.length <= REFUSAL_LOOP_COMMAND_CHARS, "repeated command is clipped to 120 characters");
  assert(!clipped.includes("\n") && !clipped.includes("\u001b"), "repeated command is sanitised");
}

// The new cause is a terminal cap everywhere the existing loop cause is read.
{
  const evidence = { tool: "bash", count: 5, command, fingerprint: "bash command" };
  const result: DispatchResult = {
    role: "ops",
    ok: false,
    text: "child claims success",
    toolUses: [],
    ms: 1,
    exitCode: 143,
    killCause: "refusal-loop",
    refusalLoopEvidence: evidence,
  };
  const taxonomy = classifyFailureCause({ kind: "dispatch-failed", killCause: result.killCause });
  equal(
    [taxonomy.cause, taxonomy.shouldRetry, taxonomy.maxRetries],
    ["self-killed:refusal-loop", false, 0],
    "refusal-loop does not spend retry budget",
  );
  assert(failureCauseReason({ kind: "dispatch-failed", killCause: result.killCause }).includes("refusal-loop"), "driver failure reason names refusal-loop");
  assert(failureCauseReasonForClass({}, taxonomy).includes("refusal-loop"), "preclassified failure reason names refusal-loop");
  assert(!lensRetryAllowed(result), "lens retry is closed for refusal-loop");
  const lensRow = {
    ...result,
    lens: "security",
    findings: [],
    attempts: 1,
    blocked: true,
    startMs: 0,
  } as never;
  assert(capKillSummary([lensRow]).capKill === "refusal-loop", "lens cap summary carries refusal-loop");
  const adversarial = classifyDispatchOutcome(result);
  equal(
    [adversarial.cause, adversarial.shouldRetry, adversarial.maxRetries],
    ["self-killed:refusal-loop", false, 0],
    "adversarial classification agrees",
  );
  const report = formatSingleReport("refusal-test", "ops", result);
  assert(report.includes("refusal-loop") && report.includes(command), "dispatch report names cause and command");
  assert(!report.includes("finished"), "dispatch report cannot be read as normal completion");
  assert(!report.includes("child claims success"), "dispatch report does not trust the child narrative");
  const priority = resolveKillCause({
    loopKilled: false,
    refusalLoopKilled: true,
    inactivityKilled: true,
    toolInactivityKilled: false,
    timedOut: true,
    tokenBudgetKilled: false,
    aborted: false,
  });
  assert(priority === "refusal-loop", "refusal-loop ranks directly after loop");
}

console.log(`\nexit ${exit}`);
process.exit(exit);

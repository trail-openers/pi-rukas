#!/usr/bin/env bun
/** Offline end-to-end coverage for #1961 through the real spawn pipeline. */
import "./lib/cancel-prompts.ts";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import { steerChild } from "../src/dispatch-steer.ts";
import { _resetPiBinaryCache } from "../src/pi-binary-resolve.ts";
import { clearSlowWatchesForTesting } from "../src/slow-notice.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "issue-1961-spawn-"));
const stub = path.join(dir, "pi");
const keys = [
  "PI_ENSEMBLE_PI_BIN",
  "PI_ENSEMBLE_ALLOW_LIVE_SPAWN",
  "PI_ENSEMBLE_TOOL_CALL_CAP",
] as const;
const saved = new Map(keys.map((key) => [key, process.env[key]]));

function event(text: string, calls = 0): string {
  return JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "text", text },
        ...Array.from({ length: calls }, (_, i) => ({
          type: "toolCall",
          id: `c${i}`,
          name: "read",
          arguments: {},
        })),
      ],
    },
  });
}

function installStub(mode: "cap" | "promise"): void {
  const initial = event("partial findings", mode === "cap" ? 2 : 0);
  const promise = event("writing the report now");
  writeFileSync(
    stub,
    `#!/bin/sh
[ "$1" = "--version" ] && { echo 1.4.0; exit 0; }
while IFS= read -r line; do
  case "$line" in
    *'"type":"prompt"'*) printf '%s\\n' '${initial}' ;;
    *'"type":"steer"'*) printf '%s\\n' '${promise}' ;;
  esac
done
sleep 30
`,
    { mode: 0o755 },
  );
  chmodSync(stub, 0o755);
  process.env.PI_ENSEMBLE_PI_BIN = stub;
  process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
  _resetPiBinaryCache();
}

async function bounded<T>(promise: Promise<T>, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("spawn fixture timed out")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

try {
  installStub("cap");
  const capped = await bounded(
    spawnSpecialist(
      { role: "explore", prompt: "audit" },
      {
        toolCallCap: 2,
        toolCallCapGraceTurns: 1,
        processGroup: true,
        timeoutMs: 5_000,
      },
    ),
  );
  assert(capped.killCause === "tool-call-cap", "the real spawn is stopped by the tool cap");
  assert(capped.text === "partial findings", "the capped spawn returns its partial report");

  installStub("promise");
  clearSlowWatchesForTesting();
  clearJobsForTesting();
  const inbox: string[] = [];
  let turns = 0;
  const waiters: Array<() => void> = [];
  const waitTurn = (wanted: number): Promise<void> =>
    new Promise((resolve) => {
      if (turns >= wanted) resolve();
      else waiters.push(() => turns >= wanted && resolve());
    });
  const { jobId, completion } = startJob(
    { sendUserMessage: (text) => inbox.push(text) },
    {
      label: "explore",
      role: "explore",
      skipDeck: true,
      work: (signal, hooks) =>
        spawnSpecialist(
          { role: "explore", prompt: "audit" },
          {
            signal,
            processGroup: true,
            timeoutMs: 5_000,
            onProgress: (state) => {
              turns = state.turns;
              hooks.onProgress(state);
              for (const wake of waiters.splice(0)) wake();
            },
            onRawEvent: hooks.onRawEvent,
            onStdin: hooks.onStdin,
          },
        ),
    },
  );
  await bounded(waitTurn(1));
  assert(steerChild(jobId, "report now", "pm-tool").delivered, "first real steer is delivered");
  await bounded(waitTurn(2));
  assert(steerChild(jobId, "report now", "pm-tool").delivered, "second real steer is delivered");
  const result: DispatchResult = await bounded(completion);
  assert(result.text === "partial findings", "the stopped child retains its partial output");
  assert(inbox.some((text) => text.includes("partial findings")), "the partial report is delivered");

  // The cap's own steer must not be answered by the event that triggered it.
  installStub("cap");
  clearJobsForTesting();
  clearSlowWatchesForTesting();
  let capTurns = 0;
  let markCapTurn2 = (): void => undefined;
  const capTurn2 = new Promise<void>((resolve) => {
    markCapTurn2 = resolve;
  });
  const cappedJob = startJob(
    { sendUserMessage: () => undefined },
    {
      label: "explore",
      role: "explore",
      skipDeck: true,
      work: (signal, hooks) =>
        spawnSpecialist(
          { role: "explore", prompt: "audit" },
          {
            signal,
            processGroup: true,
            timeoutMs: 5_000,
            toolCallCap: 2,
            toolCallCapGraceTurns: 10,
            onSteer: (message, source) => steerChild(hooks.jobId, message, source).delivered,
            onProgress: (state) => {
              capTurns = state.turns;
              hooks.onProgress(state);
              if (capTurns >= 2) markCapTurn2();
            },
            onRawEvent: hooks.onRawEvent,
            onStdin: hooks.onStdin,
          },
        ),
    },
  );
  await bounded(capTurn2);
  assert(
    steerChild(cappedJob.jobId, "report now", "pm-tool").delivered,
    "the second real steer is delivered after the cap's automatic steer",
  );
  const cappedResult: DispatchResult = await bounded(cappedJob.completion);
  assert(
    cappedResult.killCause === "abort",
    "two promise-only answers to real steers stop the child",
  );
  assert(
    cappedResult.text === "partial findings",
    "the cap-triggered steer preserves partial output",
  );
} finally {
  clearJobsForTesting();
  clearSlowWatchesForTesting();
  for (const key of keys) {
    const value = saved.get(key);
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  _resetPiBinaryCache();
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

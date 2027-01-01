#!/usr/bin/env bun
/** Offline end-to-end coverage for #1961 through the real spawn pipeline. */

import "./lib/cancel-prompts.ts";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import { dispatchCore, registerDispatchTools } from "../src/dispatch.ts";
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
  "PI_ENSEMBLE_TOOL_CALL_CAP_GRACE_TURNS",
] as const;
const saved = new Map(keys.map((key) => [key, process.env[key]]));

function event(text: string, calls = 0): string {
  return JSON.stringify({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "text", text },
        ...Array.from({ length: calls }, (_, index) => ({
          type: "toolCall",
          id: `c${index}`,
          name: "read",
          arguments: {},
        })),
      ],
    },
  });
}

function installStub(calls: number): void {
  const initial = event("partial findings", calls);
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
  installStub(2);
  const capped = await bounded(
    dispatchCore(
      { sendUserMessage: () => undefined },
      { role: "explore", prompt: "audit" },
      {
        skipDeck: true,
        toolCallCap: 2,
        toolCallCapGraceTurns: 1,
        processGroup: true,
        timeoutMs: 5_000,
      },
    ),
  );
  assert(capped.killCause === "tool-call-cap", "the real spawn is stopped by the tool cap");
  assert(capped.text === "partial findings", "the capped spawn returns its partial report");

  installStub(2);
  process.env.PI_ENSEMBLE_TOOL_CALL_CAP_GRACE_TURNS = "1";
  type RegisteredTool = {
    name: string;
    execute: (
      id: string,
      params: unknown,
      signal: AbortSignal | undefined,
      onUpdate: unknown,
      ctx: { mode: "tui"; cwd: string },
    ) => Promise<{ details: { jobId: string } }>;
  };
  const tools: RegisteredTool[] = [];
  const publicInbox: string[] = [];
  const publicPi = {
    registerTool: (tool: RegisteredTool) => tools.push(tool),
    sendUserMessage: (text: string) => publicInbox.push(text),
  } as unknown as ExtensionAPI;
  registerDispatchTools(publicPi);
  const tool = tools.find((candidate) => candidate.name === "dispatch_specialist");
  if (!tool) throw new Error("dispatch_specialist was not registered");
  await tool.execute(
    "public-cap",
    { role: "explore", prompt: "audit", maxToolCalls: 2 },
    undefined,
    undefined,
    { mode: "tui", cwd: process.cwd() },
  );
  await bounded(
    (async () => {
      while (!publicInbox.some((text) => text.includes("partial findings"))) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })(),
  );
  assert(
    publicInbox.some((text) => text.includes("partial findings")),
    "the public maxToolCalls dispatch returns the partial report",
  );
  clearJobsForTesting();
  clearSlowWatchesForTesting();

  installStub(0);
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
  assert(
    steerChild(jobId, "report now again", "pm-tool").delivered,
    "second real steer is delivered",
  );
  const result: DispatchResult = await bounded(completion);
  assert(result.text === "partial findings", "the stopped child retains its partial output");
  assert(
    inbox.some((text) => text.includes("partial findings")),
    "the partial report is delivered",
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

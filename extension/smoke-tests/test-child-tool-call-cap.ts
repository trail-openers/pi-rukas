#!/usr/bin/env bun
/** The child-side ceiling is conditional and fails closed beyond the cap. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  CHILD_TOOL_CALL_CAP_ENV,
  registerChildToolCallCap,
} from "../src/child-tool-call-cap.ts";
import { buildChildEnv, buildSpawnChildEnv } from "../src/spawn-child-env.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const previousCap = process.env[CHILD_TOOL_CALL_CAP_ENV];
const previousCaps = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
const handlers: Array<() => unknown> = [];
const pi = {
  on(event: string, handler: () => unknown) {
    if (event === "tool_call") handlers.push(handler);
  },
} as unknown as ExtensionAPI;

try {
  process.env[CHILD_TOOL_CALL_CAP_ENV] = "2";
  delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  registerChildToolCallCap(pi);
  assert(handlers.length === 1, "a stamped child gets one tool-call cap hook");
  assert(handlers[0]?.() === undefined && handlers[0]?.() === undefined, "calls at or below the cap pass");
  const refusal = handlers[0]?.() as { block?: boolean; reason?: string } | undefined;
  assert(refusal?.block === true && /partial report/.test(refusal.reason ?? ""), "the first call past the cap is refused with a report demand");

  handlers.length = 0;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  registerChildToolCallCap(pi);
  assert(handlers.length === 0, "the caps master switch disables the child-side cap");

  handlers.length = 0;
  delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env[CHILD_TOOL_CALL_CAP_ENV] = "not-a-number";
  registerChildToolCallCap(pi);
  assert(handlers.length === 0, "an invalid stamp does not silently refuse ordinary calls");

  const plan = {
    subagentGuardEnabled: false,
    trustChild: false,
    forge: { keepsLogin: false },
    ready: Promise.resolve(),
    stopForgeBroker: () => undefined,
  };
  const env = buildSpawnChildEnv("explore", plan as never, { toolCallCap: 2 });
  assert(env[CHILD_TOOL_CALL_CAP_ENV] === "2", "the spawn env carries the caller's cap to the child guard");
  const envFromPlan = buildChildEnv("explore", { ...plan, toolCallCap: 2 } as never);
  assert(
    envFromPlan[CHILD_TOOL_CALL_CAP_ENV] === "2",
    "the spawn's permission-plan path carries the cap without changing the builder call",
  );
} finally {
  if (previousCap === undefined) delete process.env[CHILD_TOOL_CALL_CAP_ENV];
  else process.env[CHILD_TOOL_CALL_CAP_ENV] = previousCap;
  if (previousCaps === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  else process.env.PI_ENSEMBLE_DISPATCH_CAPS = previousCaps;
}

console.log(`\nexit ${exit}`);
process.exit(exit);

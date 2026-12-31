#!/usr/bin/env bun
/** The child-side half of a caller-supplied tool-call cap. */

import childGuards from "../src/child-guards.ts";
import { budgetArms } from "../src/dispatch-budget-params.ts";
import { applyChildPermissionEnv } from "../src/spawn-permission.ts";
import { registerToolCallCapGuard } from "../src/tool-call-cap-guard.ts";
import { makeFakePi } from "./test-child-guards-helpers.ts";

let exit = 0;
const assert = (condition: boolean, message: string): void => {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
};

const previousCap = process.env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP;
const previousCaps = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
delete process.env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP;
delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;

{
  const handlers: Array<() => unknown> = [];
  registerToolCallCapGuard({ on: (_event, handler) => handlers.push(handler) } as never);
  assert(handlers.length === 0, "no cap means no child-side hook");
}

process.env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP = "2";
{
  const handlers: Array<() => unknown> = [];
  registerToolCallCapGuard({ on: (_event, handler) => handlers.push(handler) } as never);
  assert(handlers.length === 1, "a stamped cap registers one tool-call hook");
  assert(handlers[0]?.() === undefined, "the first call is allowed");
  assert(handlers[0]?.() === undefined, "the call at the cap is allowed");
  const refusal = handlers[0]?.() as { block?: boolean; reason?: string } | undefined;
  assert(refusal?.block === true, "the call beyond the cap is refused");
  assert(refusal?.reason?.includes("partial report") === true, "the refusal asks for a report");
}

process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
{
  const handlers: Array<() => unknown> = [];
  registerToolCallCapGuard({ on: (_event, handler) => handlers.push(handler) } as never);
  assert(handlers.length === 0, "the caps master switch disables the child-side cap");
}

{
  const env: Record<string, string> = {};
  applyChildPermissionEnv(env, {
    subagentGuardEnabled: false,
    trustChild: true,
    forge: { keepsLogin: false },
    ready: Promise.resolve(),
    stopForgeBroker: () => {},
    toolCallCap: 7,
  });
  assert(env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP === "7", "the permission plan stamps the child cap");
  applyChildPermissionEnv(env, {
    subagentGuardEnabled: false,
    trustChild: true,
    forge: { keepsLogin: false },
    ready: Promise.resolve(),
    stopForgeBroker: () => {},
  });
  assert(env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP === undefined, "an uncapped child cannot inherit a cap");
}

{
  assert(budgetArms({ maxToolCalls: 2 }).toolCallCap === 2, "the public maxToolCalls parameter arms the spawn cap");
  let refused = false;
  try {
    budgetArms({ maxToolCalls: 0 });
  } catch {
    refused = true;
  }
  assert(refused, "an invalid tool-call cap is refused at the dispatch boundary");
}

{
  const previousSubagent = process.env.PI_ENSEMBLE_SUBAGENT_MODE;
  const previousSandbox = process.env.PI_ENSEMBLE_SANDBOX_MODE;
  process.env.PI_ENSEMBLE_SUBAGENT_MODE = "1";
  process.env.PI_ENSEMBLE_SANDBOX_MODE = "1";
  process.env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP = "1";
  delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  const fake = makeFakePi();
  childGuards(fake as never);
  let results: unknown[] = [];
  for (let call = 0; call < 2; call++) {
    results = await Promise.all(
      (fake.handlers.tool_call ?? []).map((handler) =>
        handler({ toolName: "read", input: {} }, {}),
      ),
    );
  }
  assert(
    results.some(
      (result) =>
        typeof result === "object" &&
        result !== null &&
        "reason" in result &&
        String(result.reason).includes("Tool-call cap"),
    ),
    "the companion registers the cap before the strict-sandbox return",
  );
  if (previousSubagent === undefined) delete process.env.PI_ENSEMBLE_SUBAGENT_MODE;
  else process.env.PI_ENSEMBLE_SUBAGENT_MODE = previousSubagent;
  if (previousSandbox === undefined) delete process.env.PI_ENSEMBLE_SANDBOX_MODE;
  else process.env.PI_ENSEMBLE_SANDBOX_MODE = previousSandbox;
}

if (previousCap === undefined) delete process.env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP;
else process.env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP = previousCap;
if (previousCaps === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
else process.env.PI_ENSEMBLE_DISPATCH_CAPS = previousCaps;
console.log(`\nexit ${exit}`);
process.exit(exit);

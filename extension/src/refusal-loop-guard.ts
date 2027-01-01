/** refusal-loop-guard — observe guard-layer tool_call refusals inside a child. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createRefusalLoopDetector, refusalLoopEnabled } from "./refusal-loop-detector.ts";
import { appendRefusalLoopEntry, refusalLoopLogPaths } from "./refusal-loop-log.ts";
import { traceWarn } from "./trace.ts";

interface RefusalState {
  detector: ReturnType<typeof createRefusalLoopDetector>;
  logPaths: string[];
  refusedEvents: WeakMap<object, string>;
}

const states = new WeakMap<object, RefusalState>();
const wrappers = new WeakMap<object, ExtensionAPI>();
const wrapperRoots = new WeakMap<object, object>();

function stateFor(pi: ExtensionAPI): RefusalState {
  const original = pi as unknown as object;
  const key = wrapperRoots.get(original) ?? original;
  const existing = states.get(key);
  if (existing) return existing;
  const state: RefusalState = {
    detector: createRefusalLoopDetector(),
    logPaths: refusalLoopLogPaths(process.env.PI_ENSEMBLE_CHILD_TMP, process.pid),
    refusedEvents: new WeakMap<object, string>(),
  };
  states.set(key, state);
  return state;
}

/** Record a returned guard block. Non-block results are allowed calls/errors. */
export function recordGuardRefusal(pi: ExtensionAPI, event: unknown, result: unknown): void {
  if (!refusalLoopEnabled() || typeof result !== "object" || result === null) return;
  if ((result as { block?: unknown }).block !== true) return;
  if (typeof event !== "object" || event === null) return;
  try {
    const call = event as { toolName?: unknown; input?: unknown; toolCallId?: unknown };
    if (typeof call.toolName !== "string") return;
    const state = stateFor(pi);
    if (state.logPaths.length === 0) {
      state.logPaths = refusalLoopLogPaths(process.env.PI_ENSEMBLE_CHILD_TMP, process.pid);
    }
    // Pi reuses one event object while its guard hooks run. Count that call
    // once. The ID is only a lease value: fixtures and resumed sessions can
    // reuse it for a later physical call, so it must not suppress that call.
    const callId = typeof call.toolCallId === "string" ? call.toolCallId : "";
    if (state.refusedEvents.get(event) === callId) return;
    state.refusedEvents.set(event, callId);
    state.detector.observe(call.toolName, call.input);
    const refusal = state.detector.last();
    if (!refusal) return;
    const entry = {
      tool: refusal.tool,
      fingerprint: refusal.fingerprint,
      count: refusal.count,
      command: refusal.command,
    };
    const [primary, fallback] = state.logPaths;
    if (!primary) return;
    if (!appendRefusalLoopEntry(primary, entry) && fallback) {
      appendRefusalLoopEntry(fallback, entry);
    }
  } catch (err) {
    // The counter is observational: a malformed call or log fault must never
    // turn an allowed call into a refusal or break the guard's verdict.
    traceWarn(`refusal-loop: counter failed: ${String(err)}`);
  }
}

/**
 * Wrap registration, not the tool itself. This sees mode-independent guards,
 * write-fence/deletion refusals and strict permission denials without adding
 * another tool_call hook or changing their verdicts.
 */
export function wrapGuardRefusals(pi: ExtensionAPI): ExtensionAPI {
  if (typeof pi.on !== "function") return pi;
  const key = pi as unknown as object;
  const existing = wrappers.get(key);
  if (existing) return existing;
  const root = wrapperRoots.get(key) ?? key;
  const wrappedOn = (event: string, handler: unknown, ...rest: unknown[]): unknown => {
    const on = pi.on as (name: string, fn: unknown, ...args: unknown[]) => unknown;
    if (event === "tool_call" && typeof handler === "function") {
      const original = handler as (event: unknown, context: unknown) => unknown;
      const wrapped = async (event: unknown, context: unknown): Promise<unknown> => {
        const result = await original(event, context);
        recordGuardRefusal(pi, event, result);
        return result;
      };
      on.call(pi, event, wrapped, ...rest);
      return undefined;
    }
    return on.apply(pi, [event, handler, ...rest]);
  };
  // Bind every other method to the real API: session activation methods such
  // as setActiveTools must mutate the real Pi instance, not a wrapper clone.
  const wrapped = new Proxy(pi, {
    get(target, property) {
      if (property === "on") return wrappedOn;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  wrappers.set(key, wrapped);
  wrappers.set(wrapped as unknown as object, wrapped);
  wrapperRoots.set(key, root);
  wrapperRoots.set(wrapped as unknown as object, root);
  return wrapped;
}

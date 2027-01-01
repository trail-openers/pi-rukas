/** refusal-loop-guard — observe guard-layer tool_call refusals inside a child. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { claudeAuthVerdictOf } from "./bash-claude-auth.ts";
import { createRefusalLoopDetector, refusalLoopEnabled } from "./refusal-loop-detector.ts";
import {
  appendRefusalLoopEntry,
  refusalLoopLogPaths,
  refusalLoopTmpRoot,
} from "./refusal-loop-log.ts";
import { emitRefusalLoopSignal } from "./refusal-loop-signal.ts";
import { traceWarn } from "./trace.ts";

interface RefusalEventSnapshot {
  toolName: unknown;
  input: unknown;
  toolCallId: unknown;
}

interface RefusalState {
  detector: ReturnType<typeof createRefusalLoopDetector>;
  logPaths: string[];
  sessionKey: string;
}

interface EventLease {
  sessionKey: string;
  callId: string;
}

interface OriginalEvent extends RefusalEventSnapshot {
  sessionKey: string;
}

// Pi creates a separate ExtensionAPI for every loaded extension. They all
// belong to one child process, so the counter and the event leases must be
// shared by session rather than by API object.
const states = new Map<string, RefusalState>();
const refusedEvents = new WeakMap<object, EventLease>();
const originalEvents = new WeakMap<object, OriginalEvent>();
const wrappers = new WeakMap<object, ExtensionAPI>();

function stateFor(): RefusalState {
  const fallbackRoot = refusalLoopTmpRoot();
  const logPaths = refusalLoopLogPaths(
    process.env.PI_ENSEMBLE_CHILD_TMP,
    process.pid,
    fallbackRoot,
  );
  const baseKey = logPaths.length > 0 ? logPaths.join("\n") : `pid:${String(process.pid)}`;
  const existing = states.get(baseKey);
  if (existing) return existing;
  const state: RefusalState = {
    detector: createRefusalLoopDetector(),
    logPaths,
    sessionKey: baseKey,
  };
  states.set(baseKey, state);
  return state;
}

function snapshotInput(input: unknown): unknown {
  try {
    // Guards may mutate event.input in place (the bash timeout guard does).
    // Clone before the first hook so fingerprinting sees the model's arguments.
    return structuredClone(input);
  } catch {
    return input;
  }
}

/** Capture the original call before any guard handler can rewrite its input. */
export function captureGuardRefusalEvent(_pi: ExtensionAPI, event: unknown): void {
  if (!refusalLoopEnabled()) return;
  try {
    if (typeof event !== "object" || event === null) return;
    const state = stateFor();
    const key = event as object;
    const existing = originalEvents.get(key);
    if (existing?.sessionKey === state.sessionKey) return;
    const call = event as { toolName?: unknown; input?: unknown; toolCallId?: unknown };
    originalEvents.set(key, {
      sessionKey: state.sessionKey,
      toolName: call.toolName,
      input: snapshotInput(call.input),
      toolCallId: call.toolCallId,
    });
  } catch {
    // Observation must never change a guard's verdict.
  }
}

const CLAUDE_AUTH_LOOP_LABEL = "Claude Code authentication change";

/** Read a bash command without allowing a throwing input getter into a log. */
function claudeAuthRefusal(input: unknown): boolean | undefined {
  try {
    let command: unknown;
    if (typeof input === "string") {
      command = input;
      try {
        const parsed = JSON.parse(input) as unknown;
        if (parsed !== null && typeof parsed === "object") {
          command = (parsed as { command?: unknown }).command;
        }
      } catch {
        // An ordinary command string is not JSON.
      }
    } else if (input !== null && typeof input === "object") {
      command = (input as { command?: unknown }).command;
    }
    return typeof command === "string" && claudeAuthVerdictOf(command) !== undefined;
  } catch {
    return undefined;
  }
}

/** Record a returned guard block. Non-block results are allowed calls/errors. */
export function recordGuardRefusal(_pi: ExtensionAPI, event: unknown, result: unknown): void {
  if (!refusalLoopEnabled() || typeof result !== "object" || result === null) return;
  if ((result as { block?: unknown }).block !== true) return;
  if (typeof event !== "object" || event === null) return;
  try {
    const state = stateFor();
    const recorded = originalEvents.get(event);
    const snapshot = recorded?.sessionKey === state.sessionKey ? recorded : undefined;
    const call =
      snapshot ?? (event as { toolName?: unknown; input?: unknown; toolCallId?: unknown });
    if (typeof call.toolName !== "string") return;
    // Pi reuses one event object while its guard hooks run. Count that call
    // once. The ID is only a lease value: fixtures and resumed sessions can
    // reuse it for a later physical call, so it must not suppress that call.
    const callId = typeof call.toolCallId === "string" ? call.toolCallId : "";
    const lease = refusedEvents.get(event);
    if (lease?.sessionKey === state.sessionKey && lease.callId === callId) return;
    refusedEvents.set(event, { sessionKey: state.sessionKey, callId });
    let authRefusal = false;
    if (call.toolName === "bash") {
      const auth = claudeAuthRefusal(call.input);
      if (auth === undefined) return;
      authRefusal = auth;
    }
    // Auth commands can contain credentials. Count a fixed-label observation
    // instead of passing the original input through any output channel.
    const observation = authRefusal ? { command: CLAUDE_AUTH_LOOP_LABEL } : call.input;
    state.detector.observe(call.toolName, observation);
    const refusal = state.detector.last();
    if (!refusal) return;
    const entry = {
      tool: refusal.tool,
      fingerprint: refusal.fingerprint,
      count: refusal.count,
      command: authRefusal ? CLAUDE_AUTH_LOOP_LABEL : refusal.command,
    };
    const [primary, fallback] = state.logPaths;
    // Both paths are best-effort copies. In particular, deleting the primary
    // log must not erase evidence the parent has not polled yet. The explicit
    // stdout signal is independent of either file and is the parent's trust
    // decision: a child-created JSONL line alone is never enough.
    if (primary) appendRefusalLoopEntry(primary, entry);
    if (fallback && fallback !== primary) appendRefusalLoopEntry(fallback, entry);
    emitRefusalLoopSignal(entry);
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
  const wrappedOn = (event: string, handler: unknown, ...rest: unknown[]): unknown => {
    const on = pi.on as (name: string, fn: unknown, ...args: unknown[]) => unknown;
    if (event === "tool_call" && typeof handler === "function") {
      const original = handler as (event: unknown, context: unknown) => unknown;
      const wrapped = async (event: unknown, context: unknown): Promise<unknown> => {
        captureGuardRefusalEvent(pi, event);
        const result = await original(event, context);
        recordGuardRefusal(pi, event, result);
        return result;
      };
      return on.call(pi, event, wrapped, ...rest);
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
  return wrapped;
}

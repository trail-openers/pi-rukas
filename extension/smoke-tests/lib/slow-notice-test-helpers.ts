import type { RunningState } from "../../src/progress.ts";

/** A fake pi whose sendUserMessage records the notices. */
export function fakePi(notices: string[]) {
  return { sendUserMessage: (text: string, _opts?: { deliverAs?: string }) => notices.push(text) };
}

/** A fake steer core: records deliveries. */
export function recordSteers(stored: Array<{ id: string; text: string; source: string }>) {
  return (id: string, text: string, source: string) => {
    stored.push({ id, text, source });
    return { id, delivered: true, label: id };
  };
}

/** A fake scheduler that records its arms and lets the test fire them in
 * order (the elapsed timer is driven deterministically). */
export function fakeScheduler() {
  const arms: Array<{ ms: number; fire: () => void }> = [];
  return {
    arms,
    schedule: (fn: () => void, ms: number) => {
      const state = { live: true };
      const arm = {
        ms,
        fire: () => {
          if (!state.live) return;
          state.live = false;
          fn();
        },
      };
      arms.push(arm);
      return () => {
        state.live = false;
      };
    },
  };
}

/** A RunningState with all three dimensions set. */
export function stateAt(turns: number, elapsedMs = 0, tokens = 0): RunningState {
  return {
    role: "developer",
    turns,
    toolUses: turns,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns },
    totalTokens: tokens,
    elapsedMs,
    lastToolName: "bash",
    done: false,
  };
}

export const withEnv = async (env: Record<string, string | undefined>, fn: () => Promise<void>) => {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

export const MIN = 60_000;
export const M20 = 20 * MIN;
export const M40 = 40 * MIN;
export const M80 = 80 * MIN;
export const K20M = 20_000_000;
export const K40M = 40_000_000;
export const K80M = 80_000_000;

/** Threshold arithmetic for the slow-run watch, split out to keep the watch's
 * event and delivery path below the module-size limit. */

export interface SlowLevelState {
  level: number;
  base: { ms: number; turns: number; tokens: number; idleTurns: number };
}

export function dimThreshold(base: number, level: number): number {
  return Number.isFinite(base) ? base * 2 ** Math.max(0, level) : Number.POSITIVE_INFINITY;
}

/** The highest level a dimension has reached: 0 below `base`, else the
 * largest k with value ≥ base·2^(k-1). Integer doubling, so exact powers
 * stay exact. */
export function levelReached(value: number, base: number): number {
  if (base <= 0 || !Number.isFinite(value)) return 0;
  let k = 1;
  let t = base;
  while (value >= t * 2) {
    t *= 2;
    k++;
  }
  return value >= base ? k : 0;
}

/**
 * The ONE level-jump rule, shared by `feedSlowProgress` and `tickElapsed`
 * (they must never diverge): the dimensions that now meet the NEXT level's
 * threshold (`base·2^level` from the snapshotted base — no env reads), and
 * the level each crossed dimension has REACHED within its own scale (0 for
 * an un-crossed one). The caller adds the highest reached to the current
 * level, so an overshoot jumps straight to its top level, no catch-up burst.
 */
export function advanceLevel(
  w: SlowLevelState,
  values: { elapsed: number; turns: number; tokens: number; idleTurns: number },
): {
  crossedMs: boolean;
  crossedTurns: boolean;
  crossedTokens: boolean;
  crossedIdle: boolean;
  reachedMs: number;
  reachedTurns: number;
  reachedTokens: number;
  reachedIdle: number;
} {
  const thMs = dimThreshold(w.base.ms, w.level);
  const thTurns = dimThreshold(w.base.turns, w.level);
  const thTokens = dimThreshold(w.base.tokens, w.level);
  const thIdle = dimThreshold(w.base.idleTurns, w.level);
  const crossedMs = Number.isFinite(thMs) && values.elapsed >= thMs;
  const crossedTurns = Number.isFinite(thTurns) && values.turns >= thTurns;
  const crossedTokens = Number.isFinite(thTokens) && values.tokens >= thTokens;
  const crossedIdle = Number.isFinite(thIdle) && values.idleTurns >= thIdle;
  return {
    crossedMs,
    crossedTurns,
    crossedTokens,
    crossedIdle,
    // Within this dimension's own scale (starting at 1 at the threshold):
    // 0 unless it crossed.
    reachedMs: crossedMs ? levelReached(values.elapsed, thMs) : 0,
    reachedTurns: crossedTurns ? levelReached(values.turns, thTurns) : 0,
    reachedTokens: crossedTokens ? levelReached(values.tokens, thTokens) : 0,
    reachedIdle: crossedIdle ? levelReached(values.idleTurns, thIdle) : 0,
  };
}

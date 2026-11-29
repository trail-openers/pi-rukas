/**
 * lib/lean-direct-crash — the record a crashed direct visit leaves, reconstructed the way the
 * engine's own log fold reconstructs it.
 *
 * A case that drives a RESUME has to hand the engine the counters a visit that died mid-flight
 * actually left behind. Hand-writing that array would let the fixture decide where the resumed run
 * starts, which is the thing under test. So this builds the log the run would have written and asks
 * `foldLog` — the engine's own fold — where the run stands, then overlays only the two facts the
 * crashed visit had genuinely settled: the purse it spent before it died, and the red marker the
 * edge entering `direct` set.
 */
import { foldLog } from "../../src/lean/resume.ts";
import { INITIAL_COUNTERS } from "../../src/lean/state.ts";
import type { LeanRun, Step } from "../../src/lean/state.ts";

/** The issue every #2676 case runs under, which is a key of every step row. */
const CRASH_ISSUE = 2677;

/**
 * The counters the engine's own fold leaves after `steps`, with the crashed visit's two settled
 * facts overlaid. Every other number is the fold's, so the resumed run starts where a real crash
 * left it rather than where a fixture guessed.
 */
export function foldCounters(
  steps: Step[],
  buildAttempts: number,
  /** `undefined` takes the fold's own marker: the entry edge that spends a round need not set it, and
   * `ready + ok → direct` is exactly such an edge — `direct + delivered` is the move that raises `draft`. */
  draft: boolean | undefined,
  issue: number = CRASH_ISSUE,
): LeanRun["counters"] {
  const base: LeanRun = {
    schema: 1,
    issue,
    version: "test",
    models: {},
    baseSha: "",
    branch: "",
    state: "ready",
    counters: { ...INITIAL_COUNTERS },
    steps,
  };
  const folded = foldLog(base, "direct-crash fixture log").pos.counters;
  return {
    ...folded,
    buildAttempts,
    ...(draft === undefined ? {} : { draft }),
  };
}

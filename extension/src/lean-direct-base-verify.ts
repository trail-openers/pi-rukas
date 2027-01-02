/**
 * lean-direct-base-verify — the cheap base check before a direct developer is bought.
 *
 * The ordinary direct gate runs after the children have changed the tree. This check asks the
 * cheaper, independent question first: does the project's configured `verify.fast` command pass on
 * the unchanged base commit? It uses the existing baseline probe, so checkout, dependency links,
 * environment scrubbing, output bounds and the unreadable-result classification stay in one place.
 *
 * A green base costs one probe. A red is not enough to blame the base: the same command must go red
 * again in a second fresh checkout. A green, an absent tier, a disabled probe, or an unreadable
 * answer never becomes a silent green; the record says which happened and the direct step proceeds.
 */
import type {
  DirectBaseVerifyRecord,
  DirectBaseVerifyStatus,
} from "./lean-direct-base-verify-record.ts";
import { type ConfigExec, gitShow, loadWorkConfig } from "./lean/config.ts";
import { handoffAllowanceMs } from "./lean/deadline.ts";
import { tierTimeoutMs } from "./lean/tier-minutes.ts";
import { probeTierAtBase } from "./lean/verify-baseline.ts";
import { tailLines, tiersOf } from "./lean/verify-steps.ts";
import type { VerifyExec, VerifyTiers } from "./lean/verify-types.ts";
import { trace, traceWarn } from "./trace.ts";
import { readFirstConfigLine } from "./work-driver-verify-cmd.ts";

/** The part of a direct-step context the base check reads. */
export interface DirectBaseVerifyContext {
  repoRoot: string;
  issue: number;
  baseSha: string;
  deadlineMs: number | undefined;
  now: () => number;
  notConfigured?: boolean;
  exec: VerifyExec;
  /** The gate's config seam, when the caller has one; production otherwise reads the base blob. */
  loadConfig?: (repoRoot: string, baseSha: string) => Promise<{ verify: VerifyTiers }>;
  /** An injected bound for a test; production uses the configured fast-tier bound. */
  timeoutMs?: number;
  /** Additional deadline room the caller must preserve for the rest of the direct step. When this
   *  is supplied, a probe whose own bound cannot fit is unreadable rather than allowed to consume
   *  that room; without it the existing clamp-to-deadline behaviour is unchanged. */
  deadlineReserveMs?: number;
}

type Probe = Awaited<ReturnType<typeof probeTierAtBase>>;

const OUTPUT_TAIL_CHARS = 1200;
const DEFAULT_FAST_TIER_TIMEOUT_MS = 600_000;

function positiveMs(value: string | undefined): number | undefined {
  const parsed = Number(value?.trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** The fast tier has its own budget; never inherit the generic 30-minute tier default. */
async function fastTierTimeoutMs(
  opts: DirectBaseVerifyContext,
  fallback?: number,
): Promise<number> {
  const env =
    positiveMs(process.env.PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS) ??
    positiveMs(process.env.PI_ENSEMBLE_VERIFY_TIMEOUT_MS);
  if (env !== undefined) return env;
  const raw = await gitShow(
    opts.exec as ConfigExec,
    opts.repoRoot,
    `${opts.baseSha}:.pi/verify-cmd-fast-timeout-ms`,
  );
  return (
    positiveMs(raw === undefined ? undefined : readFirstConfigLine(raw)) ??
    fallback ??
    DEFAULT_FAST_TIER_TIMEOUT_MS
  );
}

function secondsSince(started: number, now: () => number): number {
  return Math.max(0, Math.round(((now() - started) / 1000) * 1000) / 1000);
}

function record(
  status: DirectBaseVerifyStatus,
  runs: number,
  started: number,
  reason: string,
  now: () => number,
  parked = false,
): DirectBaseVerifyRecord {
  const seconds = secondsSince(started, now);
  return {
    status,
    runs,
    seconds,
    reason: `${reason} (${seconds.toFixed(3)}s)`,
    ...(parked ? { parked: true as const } : {}),
  };
}

function skipped(reason: string): DirectBaseVerifyRecord {
  const clipped = reason.length <= 1200 ? reason : `${reason.slice(0, 1199)}…`;
  return {
    status: "skipped",
    runs: 0,
    seconds: 0,
    reason: `direct base fast check skipped: ${clipped}`,
  };
}

function unreadable(
  reason: string,
  runs: number,
  started: number,
  now: () => number,
): DirectBaseVerifyRecord {
  const clipped = reason.length <= 1200 ? reason : `${reason.slice(0, 1199)}…`;
  return record("unknown", runs, started, `direct base fast check unreadable: ${clipped}`, now);
}

function probeReason(probe: Probe): string {
  return "reason" in probe ? probe.reason : probe.status;
}

/** Keep the failing output inside the handback's reason budget without losing its tail. */
function outputTail(stream: string | undefined): string {
  const tail = tailLines(stream ?? "");
  if (tail === "") return "the base tier printed no output";
  return tail.length <= OUTPUT_TAIL_CHARS ? tail : `…${tail.slice(-OUTPUT_TAIL_CHARS)}`;
}

/**
 * Check the base fast tier before any direct child is dispatched.
 *
 * The returned record is always explicit: `skipped` names why no tier ran, `unknown` names an
 * unreadable answer, and `red` is parked only after two agreeing runs. No exception from a probe is
 * allowed to become a green or to prevent the ordinary direct-step error handling.
 */
export async function preDispatchBaseVerify(
  opts: DirectBaseVerifyContext,
): Promise<DirectBaseVerifyRecord> {
  const started = opts.now();
  if (process.env.PI_ENSEMBLE_VERIFY === "0")
    return skipped("the verify gate is disabled (PI_ENSEMBLE_VERIFY=0)");
  const baselineProbeSwitch = process.env.PI_ENSEMBLE_DEVELOP_BASELINE_PROBE;
  if (baselineProbeSwitch === "0" || baselineProbeSwitch === "false")
    return skipped(
      `the develop baseline probe is disabled (PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=${baselineProbeSwitch})`,
    );
  if (opts.notConfigured === true) return skipped("the run is unprepared");

  let config: { verify: VerifyTiers };
  try {
    const load =
      opts.loadConfig ??
      ((repoRoot: string, baseSha: string) =>
        loadWorkConfig(opts.exec as ConfigExec, repoRoot, baseSha));
    config = await load(opts.repoRoot, opts.baseSha);
  } catch (err) {
    return unreadable(
      `the base config could not be read: ${(err as Error)?.message ?? String(err)}`,
      0,
      started,
      opts.now,
    );
  }
  const fast = tiersOf(config.verify, undefined).find(([name]) => name === "fast")?.[1];
  if (fast === undefined) return skipped("no verify.fast tier is configured");

  let configuredBound = opts.timeoutMs;
  if (configuredBound === undefined) {
    try {
      configuredBound = await fastTierTimeoutMs(
        opts,
        config.verify.tierMinutes === undefined ? undefined : tierTimeoutMs(config.verify),
      );
    } catch (err) {
      return unreadable(
        `the fast-tier timeout could not be read: ${(err as Error)?.message ?? String(err)}`,
        0,
        started,
        opts.now,
      );
    }
  }
  const fastBound = configuredBound;
  const remaining = (): number => {
    if (opts.deadlineMs === undefined) return fastBound;
    return Math.max(
      0,
      Math.floor(
        opts.deadlineMs - opts.now() - handoffAllowanceMs() - (opts.deadlineReserveMs ?? 0),
      ),
    );
  };
  if (remaining() <= 0)
    return unreadable(
      "the cycle deadline has no room for the base fast tier",
      0,
      started,
      opts.now,
    );

  let runs = 0;
  const probe = async (): Promise<Probe> => {
    const left = remaining();
    if (left <= 0)
      return {
        status: "unknown",
        reason: "the cycle deadline has no room for the base fast tier",
      };
    if (opts.deadlineReserveMs !== undefined && fastBound > left)
      return {
        status: "unknown",
        reason: `the fast-tier bound ${String(fastBound)}ms does not fit the ${String(left)}ms left after the direct-step reserve`,
      };
    const timeoutMs = Math.max(1, Math.min(fastBound, left));
    runs += 1;
    try {
      return await probeTierAtBase({
        repoRoot: opts.repoRoot,
        baseSha: opts.baseSha,
        issue: opts.issue,
        cmd: fast,
        timeoutMs,
        remainingMs: remaining,
        // This pre-check must not execute a project setup hook in a throwaway base tree.
        useBaseSetupHook: false,
        exec: opts.exec,
      });
    } catch (err) {
      return {
        status: "unknown",
        reason: `the base probe could not be read: ${(err as Error)?.message ?? String(err)}`,
      };
    }
  };

  const first = await probe();
  if (first.status === "green") {
    const answer = record(
      "green",
      runs,
      started,
      `direct base fast check green: verify.fast passed at ${opts.baseSha.slice(0, 12)}`,
      opts.now,
    );
    trace(`lean/direct: ${answer.reason}`);
    return answer;
  }
  if (first.status !== "red") {
    const answer = unreadable(probeReason(first), runs, started, opts.now);
    traceWarn(`lean/direct: ${answer.reason}`);
    return answer;
  }

  // A single red can be a flake or a broken probe. Only two red observations in two fresh
  // checkouts earn the baseline-red hand-off; every other second answer leaves the child path open.
  const second = await probe();
  if (second.status === "red") {
    const where = `on a clean checkout of the cycle's base commit ${opts.baseSha.slice(0, 12)}, without this change`;
    const answer = record(
      "red",
      runs,
      started,
      `[baseline-red] verify.fast \`${fast.slice(0, 200)}\` ALSO FAILS ${where} — two agreeing runs; failing output:\n${outputTail(second.stream || first.stream)}`,
      opts.now,
      true,
    );
    traceWarn(`lean/direct: ${answer.reason}`);
    return answer;
  }
  const answer = unreadable(
    `the first base run was red, but the confirming run was ${second.status === "green" ? "green" : probeReason(second)}; the red is not confirmed`,
    runs,
    started,
    opts.now,
  );
  traceWarn(`lean/direct: ${answer.reason}`);
  return answer;
}

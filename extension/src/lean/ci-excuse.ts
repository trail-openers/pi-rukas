import type { CiDeps } from "./ci-deps.ts";
import { handoffAllowanceMs } from "./deadline.ts";
import type { HandlerCtx } from "./engine.ts";
/**
 * lean/ci-excuse — a red FULL tier whose every failure line the base commit also printed.
 *
 * When `ci`'s full tier exits non-zero, this module runs the same tier at the run's `baseSha` in a throwaway
 * sibling checkout and excuses the red only when the base run printed every failure line the head run printed,
 * verbatim (`baselineExcuse`). The comparison is on the tier's own output, so it is runner-agnostic and needs no
 * roster. The accepted cost is one extra full-tier run per red full tier, bounded by the tier budget as the cycle
 * clock leaves it when the probe starts.
 *
 * Neither side may rest on a run that observed nothing: the head side must have ANSWERED with an exit code
 * ({@link ciTierObserved}), and the base side must classify as red, which {@link classifyBaseRun} grants only to a
 * run that exited with a code and printed its own output.
 */
import { PREEXISTING_NAMES_CAP, PREEXISTING_NAME_MAX_CHARS } from "./state-outcome-maps.ts";
import type { PreexistingTierRecord } from "./state-outcome-maps.ts";
import { baselineExcuse } from "./verify-baseline-excuse.ts";
import {
  baselineProbeWorktreePath,
  probeTierAtBase,
  tierExitCode,
  tierObserved,
} from "./verify-baseline.ts";
import { VerifyInfraError } from "./verify-types.ts";

/** The tier name the full tier's record is keyed by, in `ci`'s own outcome. */
export const CI_FULL_TIER = "full";

/**
 * Did the head run observe the work? `tierObserved` rules out a kill, an overflow and an un-startable command;
 * on top of it the run must have answered with a numeric exit code, since a rejection that stamped nothing would
 * grade the excuse on a stream nobody produced.
 */
export function ciTierObserved(ran: unknown): boolean {
  if (!tierObserved(ran)) return false;
  if (ran === null || typeof ran !== "object") return false;
  if (!("stdout" in (ran as object))) return false;
  return tierExitCode(ran) !== undefined;
}

/**
 * The record of a red full tier excused over the base commit, or `undefined` when it is not excused.
 *
 * `stream` is the head run's combined output and `ran` its executor result. The base side is always this call's
 * own probe of `baseSha`, bounded by `timeoutMs` and the cycle deadline.
 */
export async function fullTierExcuse(opts: {
  deps: CiDeps;
  ctx: HandlerCtx;
  full: string;
  /** The full tier configured at the base; never substitute the head fallback here. */
  baseFull: string | undefined;
  wt: string;
  stream: string;
  ran: unknown;
  timeoutMs: number;
}): Promise<{ kind: "excused"; record: PreexistingTierRecord } | { kind: "refused"; why: string }> {
  const { deps, ctx, full, baseFull, wt, stream, ran, timeoutMs } = opts;
  if (baseFull === undefined || baseFull.trim() === "")
    return {
      kind: "refused",
      why: "the base commit has no full verify tier to compare against",
    };
  if (!ciTierObserved(ran))
    return {
      kind: "refused",
      why: "the head tier's run was not observed (killed, overflowed, or no exit code)",
    };
  const baseSha = ctx.run.baseSha;
  const probe = await probeTierAtBase({
    repoRoot: ctx.repoRoot,
    baseSha,
    issue: ctx.issue,
    cmd: baseFull,
    timeoutMs,
    remainingMs: () => {
      const deadline = ctx.run.deadlineMs;
      return deadline === undefined
        ? timeoutMs
        : Math.max(0, Math.floor(deadline - ctx.now() - handoffAllowanceMs()));
    },
    exec: deps.exec,
  });
  if (probe.status === "unusable" && probe.infrastructure === true)
    throw new VerifyInfraError(probe.reason);
  const excuse = baselineExcuse({
    tierName: CI_FULL_TIER,
    cmd: full,
    baseCmd: baseFull,
    baseSha,
    probe,
    headStream: stream,
    baseStream: probe.stream,
    headRoot: wt,
    probeRoot: baselineProbeWorktreePath(ctx.repoRoot, ctx.issue),
    bothWays: true,
  });
  if (excuse.kind !== "excused") return { kind: "refused", why: excuse.why };
  // The same failures end the same way: a head that exits differently from the base did something else.
  if (tierExitCode(ran) !== probe.exitCode)
    return {
      kind: "refused",
      why: `the base exited ${String(probe.exitCode ?? 0)} and the head exited ${String(tierExitCode(ran) ?? 0)}`,
    };
  // Clipped and deduplicated first, so the record holds what the validator accepts and `total` counts the
  // same names the list does; only the cap of 20 may leave `total` above the list's length.
  const folded = [...new Set(excuse.failed.map((l) => l.slice(0, PREEXISTING_NAME_MAX_CHARS)))];
  return {
    kind: "excused",
    record: {
      cmd: full,
      names: folded.slice(0, PREEXISTING_NAMES_CAP),
      total: folded.length,
      baseSha,
    },
  };
}

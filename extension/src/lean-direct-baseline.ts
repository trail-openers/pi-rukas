/**
 * lean-direct-baseline — compare a repeated direct-tier red with the same tier at the run's base.
 *
 * The direct gate is telemetry, not a merge gate: a red is excused when every failure line the head
 * printed also appeared at the base. Base-only output does not keep the leg red. The record and the
 * reason carry the names, so an excused red is disclosure rather than a silent pass.
 */
import {
  type PreexistingTierRecord,
  preexistingDisclosureReason,
  preexistingFailuresProblem,
} from "./lean/state-outcome-maps.ts";
import { baselineExcuse } from "./lean/verify-baseline-excuse.ts";
import { type BaseProbe, baselineProbeWorktreePath } from "./lean/verify-baseline.ts";
import type { ProjectRosterOutcome } from "./lean/verify-roster.ts";

export type DirectBaselineExcuse =
  | { kind: "excused"; record: PreexistingTierRecord; reason: string }
  | { kind: "refused"; why: string };

/** The tier's own stdout/stderr, excluding the executor's error-message residue. */
export function tierOutputStream(ran: unknown): string {
  const e = ran as { stdout?: unknown; stderr?: unknown } | undefined;
  return [e?.stdout, e?.stderr].filter((s): s is string => typeof s === "string").join("\n");
}

/** The shared failures a roster observed at both commits, with its durable disclosure. */
export function directRosterBaseline(
  built: ProjectRosterOutcome,
  cmd: string | undefined,
): { record?: PreexistingTierRecord; reason: string; problem?: string } {
  if (
    (built.status !== "roster" && built.status !== "red") ||
    built.record === undefined
  )
    return { reason: "" };
  const record = built.record;
  const names = [
    ...new Set(
      built.preexisting ??
        (built.status === "roster"
          ? record.failed
          : record.failed.filter((name) => record.baseFailed.includes(name))),
    ),
  ];
  if (names.length === 0) return { reason: "" };
  if (cmd === undefined)
    return {
      reason: "base excuse refused: the roster command is unavailable",
      problem: "the roster command is unavailable",
    };
  const disclosure = { cmd, names, total: names.length, baseSha: record.baseSha };
  const problem = preexistingFailuresProblem({ full: disclosure }, { complete: true });
  if (problem !== undefined)
    return { reason: `base excuse refused: ${problem}`, problem };
  return {
    record: disclosure,
    reason: preexistingDisclosureReason("roster", record.baseSha, names),
  };
}

/** Compare every observed head run with one base probe and build the disclosure. */
export function directBaselineExcuse(opts: {
  tierName: string;
  cmd: string;
  baseSha: string;
  probe: BaseProbe & { exitCode?: number };
  /** Exit statuses of every observed head run, in order; each must match the base probe. */
  headExitCodes?: readonly (number | undefined)[];
  /** The confirmed head run's exit status, compared with the base probe's. */
  headExitCode?: number;
  headStream: string;
  /** Every observed head run's own stream. Each run must match the base independently. */
  headStreams?: readonly string[];
  baseStream: string | undefined;
  headRoot: string;
  repoRoot: string;
  issue: number;
}): DirectBaselineExcuse {
  const headExitCodes = opts.headExitCodes ?? [opts.headExitCode];
  if (
    headExitCodes.length === 0 ||
    typeof opts.probe.exitCode !== "number" ||
    headExitCodes.some((code) => typeof code !== "number" || code !== opts.probe.exitCode)
  )
    return {
      kind: "refused",
      why: `the base exited ${String(opts.probe.exitCode ?? "unknown")} and the head runs exited ${headExitCodes.map((code) => String(code ?? "unknown")).join(", ")}`,
    };
  const headStreams = opts.headStreams ?? [opts.headStream];
  if (headStreams.length === 0)
    return { kind: "refused", why: "the head runs printed no stream to compare" };
  const excuses = [];
  for (const [index, headStream] of headStreams.entries()) {
    const excuse = baselineExcuse({
      tierName: opts.tierName,
      cmd: opts.cmd,
      baseSha: opts.baseSha,
      probe: opts.probe,
      headStream,
      baseStream: opts.baseStream,
      headRoot: opts.headRoot,
      probeRoot: baselineProbeWorktreePath(opts.repoRoot, opts.issue),
    });
    if (excuse.kind === "refused")
      return {
        kind: "refused",
        why: headStreams.length === 1 ? excuse.why : `head run ${index + 1}: ${excuse.why}`,
      };
    if (excuse.failed.some((line) => /\p{Cc}/u.test(line)))
      return { kind: "refused", why: "a failure line carries a control character" };
    excuses.push(excuse);
  }
  const names = [...new Set(excuses.flatMap((excuse) => excuse.failed))];
  const record: PreexistingTierRecord = {
    cmd: opts.cmd,
    names,
    total: names.length,
    baseSha: opts.baseSha,
  };
  if (opts.tierName.trim() === "" || /\p{Cc}/u.test(opts.tierName))
    return { kind: "refused", why: "the tier name is not a bounded disclosure name" };
  const problem = preexistingFailuresProblem({ full: record }, { complete: true });
  if (problem !== undefined) return { kind: "refused", why: problem };
  return {
    kind: "excused",
    record,
    reason: preexistingDisclosureReason(opts.tierName, opts.baseSha, names),
  };
}

/**
 * lean-direct-baseline — compare a repeated direct-tier red with the same tier at the run's base.
 *
 * The direct gate is telemetry, not a merge gate: a red is excused when every line the head printed
 * also appeared at the base. Unlike CI's merge excuse, base-only output does not keep the leg red.
 * The returned record is the durable disclosure; the reason is the same disclosure in the gate's words.
 */
import type { PreexistingTierRecord } from "./lean/state-outcome-maps.ts";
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
): { record?: PreexistingTierRecord; reason: string } {
  if (
    (built.status !== "roster" && built.status !== "red") ||
    built.record === undefined ||
    cmd === undefined
  )
    return { reason: "" };
  const record = built.record;
  const names =
    built.preexisting ??
    (built.status === "roster"
      ? record.failed
      : record.failed.filter((name) => record.baseFailed.includes(name)));
  if (names.length === 0) return { reason: "" };
  return {
    record: { cmd, names, total: names.length, baseSha: record.baseSha },
    reason: `pre-existing at base ${record.baseSha.slice(0, 12)}: ${names.join("; ")}`,
  };
}

/** Compare both observed head runs with one base probe and build the disclosure. */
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
  /** Every observed head run's own stream. Each run must match the base independently: a
   *  residue-only first red must not disappear when the confirming run prints a failure. */
  headStreams?: readonly string[];
  baseStream: string | undefined;
  headRoot: string;
  repoRoot: string;
  issue: number;
}): DirectBaselineExcuse {
  // The same failures must end the same way; identical text with different statuses is not an excuse.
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
      includeUnclassified: true,
    });
    if (excuse.kind === "refused")
      return {
        kind: "refused",
        why: headStreams.length === 1 ? excuse.why : `head run ${index + 1}: ${excuse.why}`,
      };
    excuses.push(excuse);
  }
  // Deduplicate complete lines before any presentation decision: distinct failures must never fold
  // onto one name, and this record is complete rather than a capped CI-style excerpt.
  const names = [...new Set(excuses.flatMap((excuse) => excuse.failed))];
  const record: PreexistingTierRecord = {
    cmd: opts.cmd,
    names,
    total: names.length,
    baseSha: opts.baseSha,
  };
  return {
    kind: "excused",
    record,
    reason: `pre-existing at base ${opts.baseSha.slice(0, 12)}: ${names.join("; ")}`,
  };
}

/**
 * lean/verify-baseline-arm — what `verify` does with a tier the BASE commit already fails.
 *
 * The step has established that one project tier is red at HEAD twice and a probe of the run's `baseSha`
 * answered `red` for the same command. Two outcomes:
 *
 *   - **GREEN for that tier**, its failures recorded, when every failure line the head printed also appears
 *     among the base run's (the rule is `baselineExcuse`);
 *   - **a RED that hands the run back**: any other answer from the excuse, or a re-run that observed
 *     nothing.
 *
 * The PROJECT ROSTER has precedence over the whole-line excuse: `arbitrate` is asked BEFORE
 * `baselineExcuse` and a `red` from it ends the arm. `uninvolved` — the roster could not read this
 * tier's report — leaves the line rule in charge. The two judgements are never combined: a roster
 * red is never made green by a line match, and a roster excuse is recorded rather than re-argued.
 */
import { PREEXISTING_NAME_MAX_CHARS, type PreexistingTierRecord } from "./state-outcome-maps.ts";
import { baselineExcuse, failureLinesOf } from "./verify-baseline-excuse.ts";
import { baselineProbeWorktreePath } from "./verify-baseline.ts";
import { type BaseProbe, baselineRedReason, tierObserved } from "./verify-baseline.ts";
import type { RosterArbitration } from "./verify-roster.ts";

/** How many of the head's failing lines one red reason names; past it it says how many it left out. */
export const BASELINE_RED_NAMES_CAP = 20;

/** What the arm decided; exactly one field is set. */
export interface BaselineRedArm {
  /** The red reason, already composed. */
  red?: string;
  /** The tier's excuse record, for the green the step may then record. */
  preexisting?: PreexistingTierRecord;
  /** Why this is infrastructure rather than a verdict — the step turns it into a throw. */
  throwReason?: string;
}

/** Settle a tier red at HEAD twice and red at the base. */
export async function baselineRedArm(opts: {
  name: string;
  cmd: string;
  rerun: { ran: unknown; stream: string };
  probe: BaseProbe & { stream?: string };
  wt: string;
  repoRoot: string;
  baseSha: string;
  /** Identifies the probe's throwaway tree, which the excuse's two-tree test reads. */
  issue: number;
  /**
   * The roster's answer about this tier, asked before the line excuse. Required even on the roster
   * switch's off arm, where the step passes a function answering `uninvolved` — so no caller can
   * forget it.
   */
  arbitrate: () => RosterArbitration;
}): Promise<BaselineRedArm> {
  const { name, cmd, baseSha } = opts;
  // The roster before the line excuse: a name it saw passing at base and failing now admits no line
  // match. It is asked only of an OBSERVED re-run — its answers come from that stream, and bytes
  // nobody saw produced grade nothing.
  const arbitration = tierObserved(opts.rerun.ran)
    ? opts.arbitrate()
    : { kind: "uninvolved" as const };
  if (arbitration.kind === "red") return { red: arbitration.reason };
  if (arbitration.kind === "excused") return { preexisting: arbitration.record };
  // The excuse reads the re-run's OUTPUT, so the re-run must have OBSERVED the work. A kill, an overflow
  // or an un-startable command still arrives with a `stdout` — the text the tier printed before the signal
  // — and that text can name the very tests the base printed.
  if (!tierObserved(opts.rerun.ran)) return {};
  const excuse = baselineExcuse({
    tierName: name,
    cmd,
    baseSha,
    probe: opts.probe,
    headStream: opts.rerun.stream,
    baseStream: opts.probe.stream,
    headRoot: opts.wt,
    probeRoot: baselineProbeWorktreePath(opts.repoRoot, opts.issue),
  });
  if (excuse.kind === "refused")
    return { red: baselineRedReason(name, cmd, baseSha, headFailureNames(opts.rerun.stream)) };
  return { preexisting: excuse.record };
}

/** A name past the disclosure's per-row bound is clipped so one row cannot crowd out the rest. The roster
 * bounds a name by this ceiling, one shorter than the record reader's own (`ROSTER_PATH_MAX_CHARS`): a
 * roster name is a test name, so it is bounded by the rule for names, while the wider ceiling stays the
 * reader's backstop for any roster it is handed. Exported so the roster and the excuse arm clip once. */
export const clipName = (line: string) =>
  line.length > PREEXISTING_NAME_MAX_CHARS ? line.slice(0, PREEXISTING_NAME_MAX_CHARS) : line;

/**
 * The head's failing lines this step READ: the bounded list, plus a separate count sentence for what
 * the cap left off. The count is NOT a list item — every item is a failing line — and it is a sentence
 * THIS step wrote, which is what tells it apart from project bytes saying the same words.
 */
function headFailureNames(stream: string): [names: readonly string[], omitted?: string] {
  const all = failureLinesOf(stream);
  const kept = all.slice(0, BASELINE_RED_NAMES_CAP).map(clipName);
  const omitted =
    all.length > kept.length ? `omitted ${String(all.length - kept.length)} more` : undefined;
  return omitted === undefined ? [kept] : [kept, omitted];
}

/**
 * headless/cycle-activity — repetition and failing-check signals for one run.
 *
 * The lean step log is the cycle's execution record: one entry per visit,
 * including a write-ahead entry whose handler never answered. A direct or
 * review visit can also carry an `activity` record for work inside that visit.
 * Count those rounds, and read failures only from typed, stable-name fields.
 * Never copy `reason`, command output, test output, or file contents into the
 * host result.
 */
import {
  type StepActivity,
  buildActivity,
  stableActivityName,
  stableCheckName,
  stableGateName,
} from "../lean/activity.ts";
import type { Outcome, Step } from "../lean/state.ts";

export interface FailingCheck {
  name: string;
  count: number;
}

export interface CycleActivity {
  /** Work rounds per step, present only when at least one step ran more than once. */
  roundsPerStep?: Record<string, number>;
  /** The most frequently named failing check or gate, with deterministic first-seen ties. */
  mostFrequentFailingCheck?: FailingCheck;
}

/** Only actual arrays are name lists. A malformed string must not be spread into characters. */
function nameList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Count each name at most once per legacy step visit, even if a record lists it twice. */
function addVisit(counts: Map<string, number>, values: readonly unknown[]): void {
  const seen = new Set<string>();
  for (const value of values) {
    const name = stableCheckName(value);
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
}

/** Count one red observation. Duplicate names within that observation are one failure. */
function addRound(counts: Map<string, number>, values: readonly unknown[], fallback: string): void {
  const seen = new Set<string>();
  for (const value of values) {
    const name = stableActivityName(value);
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (seen.size === 0) counts.set(fallback, (counts.get(fallback) ?? 0) + 1);
}

/** The stable gate names a red records, or the gate itself when no attribution is usable. */
function addRed(step: Step, outcome: Outcome, failures: Map<string, number>): void {
  if (outcome.kind !== "red") return;
  const names = nameList(outcome.red?.tiers)
    .map(stableGateName)
    .filter((name) => name !== undefined);
  addVisit(failures, names.length > 0 ? names : [step.state]);
}

/** Names from an excused failure are counted by the stable tier, never its raw output lines. */
function addPreexisting(outcome: Outcome, failures: Map<string, number>): void {
  const records = objectValue(
    outcome.preexistingFailures ?? outcome.directVerify?.preexistingFailures,
  );
  if (records === undefined) return;
  for (const [tier, record] of Object.entries(records)) {
    if (stableGateName(tier) !== undefined && Array.isArray(objectValue(record)?.names))
      addVisit(failures, [tier]);
  }
}

interface DirectRead {
  names: string[];
  incomplete: boolean;
}

/** The direct gate's structured names. A red with no usable names identifies the direct gate. */
function directRead(outcome: Outcome): DirectRead {
  const verify = objectValue(outcome.directVerify);
  if (verify === undefined || verify.verdict !== "red") return { names: [], incomplete: false };
  const names: string[] = [];
  const tier = objectValue(verify.tierRed);
  const tierName = stableGateName(tier?.name);
  if (tierName !== undefined) names.push(tierName);
  const newly = nameList(verify.newlyFailing);
  for (const value of newly) {
    const name = stableCheckName(value);
    if (name !== undefined) names.push(name);
  }
  const invalidTier = tier !== undefined && tierName === undefined;
  const invalidNewly =
    Array.isArray(verify.newlyFailing) &&
    newly.some((value) => stableCheckName(value) === undefined);
  const attributed = names.length > 0;
  return {
    names: attributed ? [...new Set(names)] : ["directVerify"],
    // With no usable attribution the stable direct gate is the fallback. Only
    // a partially readable list makes the exact winner unknowable.
    incomplete:
      verify.newlyFailingTruncated === true || invalidTier || (invalidNewly && attributed),
  };
}

/** Proven review findings name the check that failed; their commands and text stay behind. */
function addProof(step: Step, outcome: Outcome, failures: Map<string, number>): void {
  const rows = nameList(outcome.proofBlocking).flatMap((value) => {
    const row = objectValue(value);
    return row !== undefined && typeof row.check === "string" ? [row] : [];
  });
  if (rows.length === 0) return;
  const names: string[] = [];
  for (const row of rows) {
    const name = stableCheckName(row.check);
    if (name !== undefined) names.push(name);
  }
  addVisit(failures, names.length > 0 ? names : [step.state]);
}

function attemptRows(
  outcome: Outcome | undefined,
): readonly { ran: boolean; failed: number; errors: number }[] {
  const rows = outcome?.attempts?.rows;
  return Array.isArray(rows) ? rows : [];
}

/** Older records have no activity object; their typed review record still reveals a correction. */
function legacyRuns(step: Step, outcome: Outcome | undefined): number {
  if (step.state !== "direct") return 1;
  if (outcome?.ticketReview?.rounds === 2) return 2;
  if (outcome?.attempts !== undefined)
    return Math.max(1, attemptRows(outcome).filter((row) => row.ran).length);
  return 1;
}

function addActivity(step: Step, activity: StepActivity, failures: Map<string, number>): boolean {
  for (const round of activity.failures) addRound(failures, round, step.state);
  return activity.incomplete === true;
}

/** Fold one run's step log into the two optional host fields. */
export function cycleActivity(steps: readonly Step[]): CycleActivity {
  const visits = new Map<string, number>();
  const failures = new Map<string, number>();
  let incomplete = false;
  for (const step of steps) {
    const outcome = objectValue(step.outcome) as Outcome | undefined;
    const activity = outcome === undefined ? undefined : buildActivity(outcome.activity);
    visits.set(
      step.state,
      (visits.get(step.state) ?? 0) + (activity?.runs ?? legacyRuns(step, outcome)),
    );
    if (outcome === undefined) continue;
    if (activity !== undefined) {
      incomplete ||= addActivity(step, activity, failures);
      if (activity.failures.length > 0) continue;
    }
    // An activity record can exist only for its round count. If it has no
    // failure observations, still read the outcome's typed legacy attribution.
    addRed(step, outcome, failures);
    const direct = directRead(outcome);
    incomplete ||= direct.incomplete;
    if (attemptRows(outcome).some((row) => row.failed > 0 || row.errors > 0)) incomplete = true;
    addVisit(failures, direct.names);
    addPreexisting(outcome, failures);
    addProof(step, outcome, failures);
  }

  const repeated = [...visits].filter(([, count]) => count > 1);
  let mostFrequent: FailingCheck | undefined;
  if (!incomplete) {
    for (const [name, count] of failures) {
      if (mostFrequent === undefined || count > mostFrequent.count) mostFrequent = { name, count };
    }
  }
  return {
    ...(repeated.length === 0 ? {} : { roundsPerStep: Object.fromEntries(repeated) }),
    ...(mostFrequent === undefined ? {} : { mostFrequentFailingCheck: mostFrequent }),
  };
}

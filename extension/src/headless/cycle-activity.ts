/**
 * headless/cycle-activity — repetition and failing-check signals for one run.
 *
 * The lean step log is the cycle's execution record: one entry per visit,
 * including a write-ahead entry whose handler never answered. Count those
 * entries by stable state name, and read failures only from typed gate
 * attribution. In particular, never copy `reason`, command output, or test
 * output into the host result.
 */
import type { Outcome, Step } from "../lean/state.ts";

export interface FailingCheck {
  name: string;
  count: number;
}

export interface CycleActivity {
  /** Visits per step, present only when at least one step visited more than once. */
  roundsPerStep?: Record<string, number>;
  /** The most frequently named failing check or gate, with deterministic first-seen ties. */
  mostFrequentFailingCheck?: FailingCheck;
}

const NAME_MAX = 300;

/** A stable identifier, not a log line. The loader normally bounds these already;
 * the projection must also judge logs supplied by another caller. */
function stableName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (
    value.trim() === "" ||
    value.trim() !== value ||
    value.length > NAME_MAX ||
    value.includes(": ") ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  )
    return undefined;
  return value;
}

/** Gate and tier identifiers are single tokens; test names may contain spaces. */
function tierName(value: unknown): string | undefined {
  const name = stableName(value);
  return name !== undefined && /^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/.test(name) ? name : undefined;
}

/** Only actual arrays are name lists. A malformed string must not be spread into characters. */
function nameList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Count each name at most once per step visit, even if a record lists it twice. */
function addVisit(counts: Map<string, number>, values: readonly unknown[]): void {
  const seen = new Set<string>();
  for (const value of values) {
    const name = stableName(value);
    if (name === undefined || seen.has(name)) continue;
    seen.add(name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
}

/** The stable gate names a red records, or the gate itself when older records
 * did not carry an attribution. Criterion ids are acceptance criteria, not check
 * names, so they are deliberately not folded into this field. */
function redNames(step: Step, outcome: Outcome): unknown[] {
  const names = nameList(outcome.red?.tiers)
    .map(tierName)
    .filter((name) => name !== undefined);
  return names.length > 0 ? names : [step.state];
}

/** Names from an excused failure are still failures the head observed. The
 * command and base sha are deliberately not names for this host field. */
function preexistingNames(outcome: Outcome): unknown[] {
  const records = outcome.preexistingFailures ?? outcome.directVerify?.preexistingFailures;
  if (typeof records !== "object" || records === null || Array.isArray(records)) return [];
  return Object.entries(records).flatMap(([tier, record]) => {
    if (tierName(tier) === undefined || typeof record !== "object" || record === null) return [];
    return [tier, ...nameList((record as { names?: unknown }).names)];
  });
}

/** The direct gate's named failures. A red with no names still identifies the
 * direct gate rather than silently disappearing from the host result. */
function directNames(outcome: Outcome): unknown[] {
  const verify = outcome.directVerify;
  if (typeof verify !== "object" || verify === null || Array.isArray(verify)) return [];
  const names: unknown[] =
    verify.verdict === "red"
      ? [
          ...(typeof verify.tierRed !== "object" || verify.tierRed === null
            ? []
            : [tierName(verify.tierRed.name)]),
          ...nameList(verify.newlyFailing).map(stableName),
        ]
      : [];
  const valid = names.filter((name) => name !== undefined);
  if (valid.length > 0) return valid;
  return verify.verdict === "red" ? ["directVerify"] : [];
}

/** Proven review findings name the check that failed; their commands and text
 * stay behind. */
function proofNames(outcome: Outcome): unknown[] {
  return nameList(outcome.proofBlocking).flatMap((row) => {
    if (typeof row !== "object" || row === null || Array.isArray(row)) return [];
    return [(row as { check?: unknown }).check];
  });
}

/** Fold one run's step log into the two optional host fields. */
export function cycleActivity(steps: readonly Step[]): CycleActivity {
  const visits = new Map<string, number>();
  const failures = new Map<string, number>();
  for (const step of steps) {
    visits.set(step.state, (visits.get(step.state) ?? 0) + 1);
    const outcome = step.outcome;
    if (typeof outcome !== "object" || outcome === null) continue;
    if (outcome.kind === "red") addVisit(failures, redNames(step, outcome));
    addVisit(failures, directNames(outcome));
    addVisit(failures, preexistingNames(outcome));
    addVisit(failures, proofNames(outcome));
  }

  const repeated = [...visits].filter(([, count]) => count > 1);
  let mostFrequent: FailingCheck | undefined;
  for (const [name, count] of failures) {
    if (mostFrequent === undefined || count > mostFrequent.count) mostFrequent = { name, count };
  }
  return {
    ...(repeated.length === 0 ? {} : { roundsPerStep: Object.fromEntries(repeated) }),
    ...(mostFrequent === undefined ? {} : { mostFrequentFailingCheck: mostFrequent }),
  };
}

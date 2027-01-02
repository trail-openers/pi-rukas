/**
 * lean/activity — the durable, name-only record of work repeated inside a step.
 *
 * A step's final outcome can replace an earlier gate reading. The activity
 * record keeps the number of work rounds and one stable-name list per red
 * observation, so the host projection can count work that the final verdict
 * no longer shows. It never carries commands, reasons, logs or file contents.
 */
import { ROSTER_PATH_MAX_CHARS } from "./state-outcome-maps.ts";

export interface StepActivity {
  /** Total work rounds in this visit, including its initial round. */
  runs: number;
  /** Stable check names per red observation; duplicates across rounds are intentional. */
  failures: string[][];
  /** A name list was cut, so an exact most-frequent check cannot be projected. */
  incomplete?: true;
}

const ACTIVITY_RUNS_MAX = 1_000;
const ACTIVITY_ROUNDS_MAX = 1_000;
const ACTIVITY_NAMES_PER_ROUND_MAX = 300;
const GATE_NAME_MAX = 64;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function bounded(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value !== "" &&
    value.trim() === value &&
    value.length <= max &&
    !CONTROL.test(value)
  );
}

/** Gate and tier identifiers are single tokens, never output lines. */
export function stableGateName(value: unknown): string | undefined {
  return bounded(value, GATE_NAME_MAX) && /^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/.test(value)
    ? value
    : undefined;
}

function pathLike(value: string): boolean {
  const prefix = value.split(/::|:/, 1)[0] ?? value;
  return /[\\/]/.test(prefix) || prefix.includes(".");
}

/** Spaces are valid in parameterised test ids, but not in an ordinary prose line. */
function whitespaceIsIdentifier(value: string): boolean {
  const withoutBrackets = value.replace(/\[[^\]\n]*\]/g, "");
  if (!/\s/.test(withoutBrackets)) return true;
  const parameterised = /^(.*?):\s+([\s\S]*)$/.exec(value);
  return (
    parameterised !== null && pathLike(parameterised[1] ?? "") && !/\s/.test(parameterised[1] ?? "")
  );
}

/**
 * A structured test/check identifier, not a log line. Pytest-style `::` ids and
 * parameterised names (including spaces) are accepted; arbitrary prose and
 * failure-output markers are not.
 */
export function stableCheckName(value: unknown): string | undefined {
  if (!bounded(value, ROSTER_PATH_MAX_CHARS) || /^[✗✖×]/u.test(value)) return undefined;
  if (/^(?:[\\/]|[A-Za-z]:[\\/])/.test(value)) return undefined;
  // A JUnit classname is prefixed to the test name with `::`. A colon-space in
  // that prefix is a log line, not part of a structured test identifier.
  const separator = value.indexOf("::");
  if (separator >= 0 && value.slice(0, separator).includes(": ")) return undefined;
  const parameter = /:\s+([\s\S]*)$/.exec(value)?.[1];
  if (
    parameter !== undefined &&
    /\b(?:failed|failure|output|logs?)\b|^\d+\s+tests?\b/i.test(parameter)
  )
    return undefined;
  if (!whitespaceIsIdentifier(value)) return undefined;
  const simple = /^[A-Za-z0-9_.-]+$/.test(value);
  return simple || pathLike(value) || value.includes("::") ? value : undefined;
}

/**
 * A name recorded by either a test gate or a forge row. Forge check names may
 * contain spaces and punctuation; they remain bounded, single-line names, not
 * output. Test identifiers keep the stricter {@link stableCheckName} grammar.
 */
export function stableActivityName(value: unknown): string | undefined {
  const check = stableCheckName(value);
  if (check !== undefined) return check;
  if (!bounded(value, ROSTER_PATH_MAX_CHARS) || /^[✗✖×]/u.test(value)) return undefined;
  if (/^(?:[\\/]|[A-Za-z]:[\\/])/.test(value)) return undefined;
  if (/\b(?:failed|failure|output|logs?)\b/i.test(value) || /^\d+\s+tests?\b/i.test(value))
    return undefined;
  const colon = /^(.*?):\s+([\s\S]*)$/.exec(value);
  if (
    colon !== null &&
    (!/^[A-Za-z0-9_.-]+$/.test(colon[1] ?? "") || !/^[A-Za-z0-9_.-]+$/.test(colon[2] ?? ""))
  )
    return undefined;
  return value;
}

/** Why an activity record is not safe to carry into a result projection. */
export function activityProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome activity must be an object";
  const activity = value as Record<string, unknown>;
  if (
    typeof activity.runs !== "number" ||
    !Number.isSafeInteger(activity.runs) ||
    (activity.runs as number) < 1 ||
    (activity.runs as number) > ACTIVITY_RUNS_MAX
  )
    return "outcome activity.runs must be a positive bounded integer";
  if (!Array.isArray(activity.failures) || activity.failures.length > ACTIVITY_ROUNDS_MAX)
    return "outcome activity.failures must be a bounded array of rounds";
  for (const round of activity.failures as unknown[]) {
    if (!Array.isArray(round) || round.length === 0 || round.length > ACTIVITY_NAMES_PER_ROUND_MAX)
      return "outcome activity.failures rows must be non-empty bounded name lists";
    for (const name of round)
      if (stableActivityName(name) === undefined)
        return "outcome activity.failures rows must contain stable check names";
  }
  if (activity.incomplete !== undefined && activity.incomplete !== true)
    return "outcome activity.incomplete must be true when present";
  return undefined;
}

/** Rebuild only the validated, name-only activity fields. */
export function buildActivity(value: unknown): StepActivity | undefined {
  if (activityProblem(value) !== undefined) return undefined;
  const activity = value as Record<string, unknown>;
  return {
    runs: activity.runs as number,
    failures: (activity.failures as unknown[][]).map((round) => [...round] as string[]),
    ...(activity.incomplete === true ? { incomplete: true as const } : {}),
  };
}

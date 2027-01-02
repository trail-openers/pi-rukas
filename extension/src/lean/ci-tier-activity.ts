/**
 * Record stable check names from CI rows without retaining forge prose.
 */
import { type StepActivity, stableActivityName } from "./activity.ts";

export interface CiActivityRow {
  name?: unknown;
  state?: unknown;
  bucket?: unknown;
  blocking?: unknown;
}

type Grade = (row: CiActivityRow) => string | undefined;

/** Keep one stable-name observation per work round, not one per poll. */
export function createFailureObserver(
  activity: StepActivity | undefined,
  grade: Grade,
): (rows: CiActivityRow[] | undefined) => void {
  let failureRound = 0;
  return (rows) => {
    if (activity === undefined || rows === undefined) return;
    const names: string[] = [];
    for (const row of rows) {
      const rowGrade = grade(row);
      if (rowGrade !== "red" && rowGrade !== "not-passing") continue;
      const name = stableActivityName(row.name);
      if (name !== undefined && !names.includes(name)) names.push(name);
    }
    if (names.length === 0) return;
    if (failureRound === activity.runs) {
      const round = activity.failures[activity.failures.length - 1];
      if (round !== undefined)
        for (const name of names) if (!round.includes(name)) round.push(name);
      return;
    }
    failureRound = activity.runs;
    activity.failures.push(names);
  };
}

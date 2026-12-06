/**
 * lean/verify-baseline-arm — the failing-name clip the roster and the baseline excuse share.
 *
 * Both readers print the names of failing tests in one disclosure row, and a name past the row's bound is
 * cut here so one row cannot crowd out the rest. The rule that decides a tier's excuse lives in
 * `verify-baseline-excuse.ts` (`baselineExcuse`), and the project roster's rule in `verify-roster.ts`.
 */
import { PREEXISTING_NAME_MAX_CHARS } from "./state-outcome-maps.ts";

/** A name past the disclosure's per-row bound is clipped so one row cannot crowd out the rest. The roster
 * bounds a name by this ceiling, one shorter than the record reader's own (`ROSTER_PATH_MAX_CHARS`): a
 * roster name is a test name, so it is bounded by the rule for names, while the wider ceiling stays the
 * reader's backstop for any roster it is handed. Exported so the roster and the excuse arm clip once. */
export const clipName = (line: string) =>
  line.length > PREEXISTING_NAME_MAX_CHARS ? line.slice(0, PREEXISTING_NAME_MAX_CHARS) : line;

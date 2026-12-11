/**
 * lean/seed-base — the base the launch line reports.
 *
 * Its own module because `command.ts` sits at AGENTS.md §12's line cap, and because the pair
 * `baseSha`/`baseRef` has to be read as ONE value: the ref is the only record of WHERE the base sha
 * was read from, so a line that prints the commit has to print the ref it came from with it.
 */
import type { LeanRun } from "./state.ts";

/** The base fields of a run: the commit it builds on, and the ref that commit was read from. */
export type LeanBase = Pick<LeanRun, "baseSha"> & { baseRef?: string };

/**
 * The run fields a caller may seed a first run with — all optional, since the engine ships a default for each.
 * The base pair is included and is written together: the ref is the only record of WHERE the sha came from.
 */
export type SeedFields = Partial<
  Pick<
    LeanRun,
    | "version"
    | "models"
    | "baseSha"
    | "baseRef"
    | "branch"
    | "callerMerge"
    | "unprepared"
    | "callerVerify"
  >
>;

/**
 * The seed's base pair as a first run carries it, and the one place that rule is written. The pair travels
 * together because the ref is the only record of WHERE the sha was read from, so a seed cannot carry one
 * without the other and no call site gets to split it.
 */
export function seededBase(
  seed: { baseRef?: string } | undefined,
  baseSha: string,
): LeanBase {
  return seed?.baseRef === undefined ? { baseSha } : { baseSha, baseRef: seed.baseRef };
}

/**
 * The base the launch line reports: the commit the run built on, and the ref it was read from.
 *
 * Only a run that HAS a base prints one — a refused run has none, and ` — base @` would be the line
 * claiming a base the cycle never resolved. A base without its ref still prints, marked as unrecorded:
 * a record written before the ref was recorded carries the sha and nothing about its provenance, and
 * that is disclosed rather than dropped.
 */
export function baseSummary(run: LeanBase): string {
  if (run.baseSha === "") return "";
  return ` — base ${run.baseRef ?? "(ref not recorded)"}@${run.baseSha}`;
}

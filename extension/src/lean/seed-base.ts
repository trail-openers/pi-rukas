/**
 * lean/seed-base — the base the launch line reports.
 *
 * Its own module because `command.ts` sits at AGENTS.md §12's line cap, and because the pair
 * `baseSha`/`baseRef` has to be read as ONE value: the ref is the only record of WHERE the base sha
 * was read from, so a line that prints the commit has to print the ref it came from with it.
 */
import type { LeanRun } from "./state.ts";

/** The base fields of a run: the commit it builds on, the ref that commit was read from, and — only
 * for a run whose caller named a branch (`--base`) — the name it was given. */
export type LeanBase = Pick<LeanRun, "baseSha"> & { baseRef?: string; callerBase?: string };

/**
 * The seed's base fields as a first run carries them, and the one place that rule is written. The pair travels
 * together because the ref is the only record of WHERE the sha was read from, so a seed cannot carry one
 * without the other and no call site gets to split it. The caller's named branch rides beside them for the
 * same reason: the PR's target is part of what the base IS, and a later reader must not reconstruct it.
 */
export function seededBase(
  seed: Pick<LeanRun, "baseRef" | "callerBase"> | undefined,
  baseSha: string,
): LeanBase {
  return {
    baseSha,
    ...(seed?.baseRef === undefined ? {} : { baseRef: seed.baseRef }),
    ...(seed?.callerBase === undefined ? {} : { callerBase: seed.callerBase }),
  };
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

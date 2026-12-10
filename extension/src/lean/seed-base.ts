import type { SeedFields } from "./run-opts.ts";
import type { LeanRun } from "./state.ts";

/**
 * The base fields of a run, and the seed the engine builds its first record from.
 *
 * `baseSha` and `baseRef` travel together because the ref is the only record of WHERE the sha was read from,
 * and a run that cannot say so is the stale-base defect the fetched-base resolution exists to remove: the
 * launch line prints the ref, and any later claim about the base's provenance has nothing else to read. They
 * live here, and only here, so a seed cannot carry a sha whose ref was never named and a summary cannot print
 * one the record does not hold.
 *
 * The seed type is declared in `run-opts.ts`, beside the options a start brings, and re-exported here so the
 * pair's helpers and the shape a caller seeds with sit together. `engine.ts` and `command.ts` both sit at
 * AGENTS.md §12's line cap, which is why the pair is imported rather than restated at each site.
 */

/** The base fields of a run: the commit it builds on, and the ref that commit was read from. */
export type LeanBase = Pick<LeanRun, "baseSha"> & { baseRef?: string };

/** The run fields a caller may seed a first run with, declared beside the options a start brings. */
export type { SeedFields };

/** The seed's base pair as a first run carries it — see the module header for why it is one value. */
export function seededBase(seed: Partial<SeedFields> | undefined): LeanBase {
  const baseSha = seed?.baseSha ?? "";
  return seed?.baseRef === undefined ? { baseSha } : { baseSha, baseRef: seed.baseRef };
}

/**
 * The base the launch line reports: the commit the run built on, and the ref it was read from.
 *
 * Only a run that HAS a base prints one — a refused run has none, and ` — base @` would be the line
 * claiming a base the cycle never resolved. A base without its ref still prints, marked as unrecorded: the
 * ref has been recorded since this pair shipped, so a record that lacks it is disclosed rather than dropped.
 */
export function baseSummary(run: LeanBase): string {
  if (run.baseSha === "") return "";
  return ` — base ${run.baseRef ?? "(ref not recorded)"}@${run.baseSha}`;
}

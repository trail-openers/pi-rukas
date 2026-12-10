/**
 * lens-review-reask-run — the round's re-dispatch of the lanes a bound ended (#2943).
 *
 * The rule is `lens-review-reask.ts`'s (which lanes are owed an ask, what the ask
 * carries, how its result lands); this module is only the dispatch, because the
 * round that owns the lanes owns the spawner, the roster and the batch counter and
 * the ask must be the SAME lens with a shorter clock rather than a second round.
 *
 * The ask is a fresh spawn of one lens (`runLensChild` again, same skill, same
 * prompt builder), not a resumed session: a bounded child is dead, and the reason
 * the shape is cheap rather than a second full round is that the ask's window is
 * what the round's clock still leaves (`askWindowMs`) and its prompt carries the
 * findings the first pass already filed, so it completes the review instead of
 * redoing it. Every other lane in `lanes` is returned untouched — five signed
 * verdicts are not re-collected to buy a sixth.
 */

import type { DispatchHost } from "./async-jobs-lifecycle.ts";
import type { runLensChild } from "./lens-review-child.ts";
import { askWindowMs, keepClause, lanesToReask, mergeReask } from "./lens-review-reask.ts";
import type { LensRunResult } from "./lens-review-types.ts";
import type { LensDef } from "./lens-review.ts";
import type { RosterEntry } from "./lens-roster.ts";

/** What the ask needs from the round that owns the lanes — the same values the first
 *  pass was spawned with, so the ask is one lens re-asked rather than a new review. */
export interface BoundedLaneReaskDeps {
  /** Every lane the round produced, healthy rows and blocked rows together. */
  lanes: LensRunResult[];
  /** The healthy roster — the ask's lens must be one of these, since a blocked
   *  entry has no skill file to spawn with. */
  healthy: LensDef[];
  lensChildFn: typeof runLensChild;
  runId: string;
  skillsDir: string;
  context: string;
  roster: RosterEntry[];
  opts: Parameters<typeof runLensChild>[0]["opts"];
  /** The host the round's children run under, threaded exactly as the fan-out threads it. */
  pi?: DispatchHost;
  bumpBatch: () => void;
  /** The bound the round armed its children with, ms; undefined when it had none. */
  roundBudgetMs?: number;
  /** What the first pass took, ms. */
  elapsedMs: number;
}

/** The lanes with the bounded ones re-asked, in the order they came back. A round
 *  with no bounded lane is returned as it was, having spawned nothing. */
export async function reaskBoundedLanes(o: BoundedLaneReaskDeps): Promise<LensRunResult[]> {
  const stalled = lanesToReask(o.lanes);
  if (stalled.length === 0) return o.lanes;
  const windowMs = askWindowMs(o.roundBudgetMs, o.elapsedMs);
  const asked = await Promise.all(
    stalled.map(async (lane) => {
      const lens = o.healthy.find((e) => e.name === lane.lens);
      if (lens === undefined) return lane;
      const keep = keepClause(lane.findings);
      const ask = await o.lensChildFn({
        lens,
        runId: `${o.runId}-reask`,
        skillsDir: o.skillsDir,
        context: o.context + (keep === undefined ? "" : `\n\n${keep}`),
        roster: o.roster,
        opts: {
          ...o.opts,
          ...(windowMs === undefined ? {} : { childBoundMs: windowMs }),
        },
        bumpBatch: o.bumpBatch,
        ...(o.pi === undefined ? {} : { pi: o.pi }),
      });
      return mergeReask(lane, ask);
    }),
  );
  const byLens = new Map(asked.map((r) => [r.lens, r]));
  return o.lanes.map((lane) => byLens.get(lane.lens) ?? lane);
}

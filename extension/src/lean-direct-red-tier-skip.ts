/**
 * lean-direct-red-tier-skip — the RED arm of the direct gate's suite-tier skip (#3032).
 *
 * The direct gate does not pay for the `verify.full` tier's head run twice: when the roster's head
 * run IS that run — the tier's own words, the same operands, the same report the gate read — the
 * roster's verdict is the tier's verdict. The GREEN arm lives with the roster itself
 * (`lean/verify-roster.ts`: an accepted run, exit 0, nothing failed, the tier's words the run's).
 * This module owns the RED arm, and it is the gate's rather than the roster's because the answer
 * depends on what the gate's own clock still holds for the tier's base probe and the legs still to
 * run — a fact the roster cannot see from inside its own run.
 */
import type { ProjectRosterRecord } from "./lean/state-outcome-maps.ts";
import { renderRosterCommand } from "./lean/verify-roster-command.ts";
import { rosterCommandIsTier } from "./lean/verify-suite-command.ts";
import type { VerifyTiers } from "./lean/verify-types.ts";

/**
 * The least room the gate's clock must still hold before the red suite-tier skip may take the
 * tier's run away (see {@link rosterRedStandsForFull}): twice this is the floor under the tier's base
 * probe and the legs after it, so the skip never buys the very `unknown` the issue is about. A
 * tier leg is a shell command the clock bounds; this is the reserve a skip demands of it.
 */
const MIN_TIER_ROOM_MS = 60_000;

/**
 * Does a RED roster head run stand for the project's `full` tier (#3032)? The run's exit was
 * non-zero — the colour the tier's own exit would only repeat — and the tier's words spell the
 * command the roster ran ({@link rosterCommandIsTier}): the roster's head run IS the tier's head
 * run, the same program with the same operands and the same report the gate read. Unlike the green
 * stand-in, the red one takes only this verbatim arm, never the predicate's word-equivalence arms:
 * a red verdict belongs to one command's run, and a `full` with words of its own is another run —
 * a tier over one directory can be red where the whole tree is green. The report stays silent in
 * the rule on purpose: a run that exited 1 having named no failure (a coverage floor) is the red
 * whose only evidence IS its exit, and the tier's own run would repeat that exit and no more. The
 * clock is the last condition — the skip stands only while it still holds {@link MIN_TIER_ROOM_MS}
 * twice over, room for the tier's base probe and the legs after it — because a gate the wall eats
 * answers `unknown`, the very verdict this skip exists to keep. The roster cannot see the clock, so
 * this arm is the gate's, and the proof-fix round's re-gate asks it the same way.
 */
export function rosterRedStandsForFull(
  record: ProjectRosterRecord | undefined,
  verify: VerifyTiers,
  wt: string,
  left: () => number,
): boolean {
  if (
    record === undefined ||
    record.headExit === undefined ||
    record.headExit === 0 ||
    left() < 2 * MIN_TIER_ROOM_MS
  )
    return false;
  // A roster command this gate cannot render is not one the tier's words can be.
  const ran = renderRosterCommand(verify, wt);
  return "bin" in ran && rosterCommandIsTier(verify.full, ran);
}

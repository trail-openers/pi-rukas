#!/usr/bin/env bun
/**
 * #2703 AC4 — the post-barrier stages may shrink an angle's items, never its
 * delivery record.
 *
 * `delivered` is a fact about what the barrier's extraction produced, not a
 * running count of what survives downstream, and the three post-barrier stages —
 * the NEVER CLAIM post-filter (`applyNeverClaimFilter`), the operator conflict
 * stage (`applyOperatorConflicts`) and its duplicate stage
 * (`applyOperatorDedupe`) — each replace `toolUses` with a narrower array via a
 * spread. If any of them recomputed the delivery record from the surviving array
 * (or dropped it with it), an angle that DELIVERED items which the operator's own
 * lines then removed would read as the degraded shape — `delivered: false` beside
 * `ok: true` — and the cache guard would refuse the entry as incoherent bytes no
 * producer writes, or a re-render would accuse a working angle of delivering
 * nothing.
 *
 * So the pair of claims here is: an angle whose items were ALL removed by a
 * post-barrier stage keeps `delivered` ABSENT and stays ok, and the spreads do
 * not invent the marker for an angle the barrier never gave one — while an angle
 * the barrier DID mark degraded keeps its marker through every spread.
 */

import { parseOperatorDirectives } from "../src/plan-directives.ts";
import { applyOperatorConflicts, withoutItems } from "../src/plan-draft-conflicts.ts";
import { applyOperatorDedupe } from "../src/plan-draft-dedupe.ts";
import type { AngleFindings, PlanItemKind } from "../src/plan-draft.ts";
import { PLAN_DEGRADED_FAILURE } from "../src/plan-investigate.ts";
import { applyNeverClaimFilter } from "../src/plan-never-claim.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const item = (kind: string, text: string): PlanItemKind =>
  ({ kind: kind as PlanItemKind["kind"], text, angle: "affected-code" }) as PlanItemKind;

/** An angle as the barrier writes it once items have been extracted. */
function angle(toolUses: PlanItemKind[], extra: Partial<AngleFindings> = {}): AngleFindings {
  return { name: "affected-code", ok: true, text: "prose", toolUses, ...extra };
}

// CONTROL for the RED proof: on a tree whose spreads rebuild the finding from
// scratch (`{ name, ok, text, toolUses }` instead of `{ ...f, toolUses }`) the
// marker below is lost, which is the only thing these rows can fail. A row that
// merely asserted `delivered === undefined` would pass vacuously there.
{
  const probe = angle([item("edge-case", "a delivered item")], { delivered: false });
  assert(
    probe.delivered === false,
    "CONTROL: the fixture carries a delivery marker for the spreads to lose",
  );
}

// ------------------------------------------- NEVER CLAIM: every item dropped

{
  // An angle that delivered two items, both matching the operator's forbidden
  // phrase, so the post-filter empties `toolUses` entirely.
  const a = angle([
    item("edge-case", "the degraded verdict records nothing delivered here"),
    item("reference", "extension/src/plan-investigate.ts names the degraded verdict"),
  ]);
  const res = applyNeverClaimFilter([a], ["the degraded verdict"]);
  assert(res.droppedCount === 2, "AC4: the post-filter dropped both items of the angle");
  assert(res.findings[0]?.toolUses.length === 0, "AC4: the angle's item list is now empty");
  assert(
    res.findings[0]?.delivered === undefined,
    "AC4: an angle emptied by the NEVER CLAIM filter keeps `delivered` absent",
  );
  assert(
    res.findings[0]?.ok === true && res.findings[0]?.failure === undefined,
    "AC4: an angle emptied by the filter is still ok — the post-filter does not re-decide the verdict",
  );
  assert(
    res.findings[0]?.failure !== PLAN_DEGRADED_FAILURE,
    "AC4: a post-filtered angle is NOT labelled degraded",
  );
  assert(
    res.disclosure.length === 2,
    "AC4: every dropped item is disclosed, so the shrink is not silent",
  );
}

{
  // The delivery marker the barrier DID write survives the same filter: an
  // angle that made reporter calls and extracted nothing (so it carries the
  // marker) keeps it when the filter has nothing to drop.
  const degradedAngle: AngleFindings = {
    name: "affected-code",
    ok: false,
    text: "prose",
    toolUses: [],
    failure: PLAN_DEGRADED_FAILURE,
    delivered: false,
  };
  const kept = angle([item("edge-case", "an item the operator did not forbid")]);
  const res = applyNeverClaimFilter([degradedAngle, kept], ["nothing matches this phrase"]);
  assert(
    res.findings[0]?.delivered === false && res.findings[0]?.ok === false,
    "AC4: the degraded angle's marker passes through the filter untouched",
  );
  assert(
    res.findings[1]?.toolUses.length === 1 && res.findings[1]?.delivered === undefined,
    "AC4: the filter never adds a delivery marker to an angle that had none",
  );
}

{
  // An angle the barrier marked degraded whose items the filter then removes
  // entirely: the marker is the barrier's record of its own extraction, and the
  // filter must not re-decide it — an angle that delivered NOTHING stays
  // degraded, unlike the angles above that delivered and were emptied here.
  const a: AngleFindings = {
    name: "test-surface",
    ok: false,
    text: "prose",
    toolUses: [item("test-surface-item", "a case that the filter will remove")],
    failure: PLAN_DEGRADED_FAILURE,
    delivered: false,
  };
  const res = applyNeverClaimFilter([a], ["the filter will remove"]);
  assert(res.findings[0]?.toolUses.length === 0, "AC4: fixture — the item was removed");
  assert(
    res.findings[0]?.delivered === false,
    `AC4: the marker survives the filter that emptied the item list (got ${String(
      res.findings[0]?.delivered,
    )})`,
  );
  assert(
    res.findings[0]?.failure === PLAN_DEGRADED_FAILURE,
    "AC4: the filter does not re-word the degraded failure it did not decide",
  );
}

// --------------------------------- operator conflict + duplicate stages

{
  // The conflict stage: the operator's own line contradicts the angle's only
  // item, so the item is dropped and the angle is left with none. The angle
  // DELIVERED, so its record must say so.
  const deliveredItem = item("edge-case", "the degraded angle records no delivery marker");
  const a = angle([deliveredItem]);
  const directives = parseOperatorDirectives(
    "PITFALLS:\n- the degraded angle records its delivery marker\n",
  );
  const res = applyOperatorConflicts([a], directives, []);
  assert(res.dropped.length === 1, "AC4: the conflict stage dropped the contradicting item");
  assert(res.dropped[0]?.reason === "operator", "AC4: the drop is disclosed as an operator drop");
  assert(
    res.findings[0]?.toolUses.length === 0,
    "AC4: the angle's item list is empty after the conflict stage",
  );
  assert(
    res.findings[0]?.delivered === undefined,
    "AC4: an angle emptied by the conflict stage keeps `delivered` absent",
  );
  assert(
    res.findings[0]?.ok === true && res.findings[0]?.failure !== PLAN_DEGRADED_FAILURE,
    "AC4: the angle the operator emptied is still ok and NOT degraded",
  );
}

{
  // The duplicate stage (runs after conflicts, sees only what they kept): the
  // item restates the operator line, so it goes, and the same invariants hold.
  const dupItem = item("edge-case", "the cache guard admits the delivery marker");
  const a = angle([dupItem]);
  const directives = parseOperatorDirectives(
    "OUT OF SCOPE:\n- the cache guard admits the delivery marker\n",
  );
  const stage1 = applyOperatorConflicts([a], directives, []);
  const stage2 = applyOperatorDedupe(stage1.findings, directives, [], stage1.endorsed);
  assert(
    stage2.dropped.length === 1 && stage2.dropped[0]?.reason === "duplicate",
    "AC4: the duplicate stage dropped the restatement",
  );
  assert(
    stage2.findings[0]?.toolUses.length === 0 && stage2.findings[0]?.delivered === undefined,
    "AC4: an angle emptied by the duplicate stage keeps `delivered` absent",
  );
  assert(stage2.findings[0]?.ok === true, "AC4: the angle the duplicate stage emptied is still ok");
}

{
  // `withoutItems` is the shared spread both stages go through. Asserted
  // directly because it is the ONE place a future edit could rebuild the finding
  // from the surviving array — dropping the marker — without touching either
  // stage's own tests. The angle here is deliberately contradictory (marker set
  // beside two delivered items): only the spread's `...f` can keep it.
  const keep = item("edge-case", "kept by the stage");
  const drop = item("edge-case", "dropped by the stage");
  const a = angle([keep, drop], { delivered: false });
  const out = withoutItems([a], new Set([drop]));
  assert(out[0]?.toolUses.length === 1, "AC4: withoutItems narrowed the item list to the survivor");
  assert(
    out[0]?.delivered === false && out[0]?.ok === true,
    `AC4: withoutItems carries the marker through alongside the narrower item list (got ${String(
      out[0]?.delivered,
    )})`,
  );
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-postfilter`);
process.exit(exit);

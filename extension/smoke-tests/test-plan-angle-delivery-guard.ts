#!/usr/bin/env bun
/**
 * #2703 AC5 — the investigation-cache guard admits the delivery group, or
 * refuses it.
 *
 * The group is ONE claim ("this angle made reporter calls and delivered
 * nothing"), carried by `delivered` with `ok: false`. The guard is the only
 * thing between a hand-edited `pi-plan-cache` file and a verbatim filing, so an
 * invalid marker value or a marker on an ok angle is a MISS. Legacy transport
 * and preflight shapes keep their cache compatibility; killed, cut and arbitrary
 * marker pairs do not. `angleDegraded` separately decides which failure is the
 * child-reporting degraded verdict.
 *
 * The group used to carry a companion extraction count and the child's cost,
 * which no consumer read; requiring them made a genuine degraded entry whose
 * replay carried no usage a permanent MISS that re-dispatches on every confirm.
 * So a group with neither of them is asserted a HIT here — the row that keeps the
 * leak #2701 exists to close from reopening. The pre-filter count is validated
 * against the finding's delivery state; optional usage figures are validated
 * because the reviewer summary reads them.
 *
 * Absence is the other half and is a real answer: an entry written before the
 * group existed (and every hand-written fixture without the marker) must stay a
 * HIT. A guard that required the group would silently invalidate every cache
 * entry on the upgrade — which reads as a re-dispatched investigation, not as a
 * broken guard.
 *
 * The table runs through the same fixture the sibling guard test uses —
 * `entry()` plus a mutation — so a row is one field, not one scenario.
 */

import { PLAN_KILLED_FAILURE } from "../src/plan-findings.ts";
import { isCacheEntry } from "../src/plan-investigation-guard.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** A well-formed entry whose barrier holds exactly one finding. */
function entry(finding: Record<string, unknown>): Record<string, unknown> {
  return {
    key: "k",
    createdAt: 1,
    inventory: { memory: [], related: [], errors: [] },
    barrier: { findings: [finding], neverClaimDisclosure: [] },
    gaps: [],
    reviewed: {
      fileable: true,
      title: "T",
      spec: "BODY",
      priorContext: [],
      labels: ["auto-filed"],
      provenance: { line: "filed by the loop", marker: { run: "cron" } },
    },
  };
}

/** The degraded finding exactly as the barrier writes it — the accepted baseline. */
function degraded(): Record<string, unknown> {
  return {
    name: "affected-code",
    ok: false,
    text: "prose",
    toolUses: [],
    failure:
      "degraded: made report_plan_item calls but delivered 0 schema-valid items (prose only)",
    delivered: false,
  };
}

/** A pre-#2703 finding: delivered items, no delivery fields at all. */
function delivered(): Record<string, unknown> {
  return {
    name: "affected-code",
    ok: true,
    text: "prose",
    toolUses: [{ kind: "edge-case", text: "an item", angle: "affected-code" }],
  };
}

console.log("the delivery group as the barrier writes it:");
{
  assert(isCacheEntry(entry(degraded())) === true, "the degraded group is a cache HIT");
  assert(
    isCacheEntry(
      JSON.parse(JSON.stringify(entry({ ...degraded(), usage: { turns: 3, toolCalls: 2 } }))),
    ) === true,
    "the degraded usage figures round-trip through the cache guard",
  );
  assert(
    isCacheEntry(entry({ ...degraded(), usage: { turns: "3" } })) === false,
    "malformed cached usage is a MISS rather than a reviewer-facing figure",
  );
  // The field the old guard made mandatory. The producer wrote the group as
  // `...(r.usage ? { cost: r.usage.cost } : {})`, so a degraded angle whose
  // replay carried no usage is a marker with NO cost — byte-for-byte the shape
  // the barrier writes. A guard that required cost called every genuine degraded
  // entry a MISS, so it re-dispatched on every confirm.
  const degradedNoCompanions = {
    name: "affected-code",
    ok: false,
    text: "prose",
    toolUses: [],
    failure:
      "degraded: made report_plan_item calls but delivered 0 schema-valid items (prose only)",
    delivered: false,
  };
  assert(
    isCacheEntry(entry(degradedNoCompanions)) === true,
    "a degraded marker carrying NEITHER companion field is a cache HIT",
  );
  assert(
    isCacheEntry(entry({ ...degraded(), cost: undefined })) === true,
    "a degraded marker with no cost is a HIT (no replay usage is not a malformed entry)",
  );
  assert(isCacheEntry(entry(delivered())) === true, "a finding with no delivery fields is a HIT");
  // Bytes an entry written before the collapse still carries. They are inert —
  // nothing reads them — so they must not invalidate a real entry.
  assert(
    isCacheEntry(entry({ ...degraded(), extractedItems: 0, cost: 0.42 })) === true,
    "a producer-shaped zero pre-filter count is a HIT",
  );
  assert(
    isCacheEntry(entry({ ...degraded(), extractedItems: 3, cost: 0.42 })) === false,
    "a degraded marker with a positive pre-filter count is a cache MISS",
  );
  const okWithNothing = { ...delivered(), ok: false, failure: "provider error mid-stream" };
  assert(
    isCacheEntry(entry(okWithNothing)) === true,
    "a failed angle with no delivery fields is a HIT (the pre-#2703 shape is not invalidated)",
  );
}

console.log("an incoherent marker is a MISS — one field, one row:");
{
  const cases: [string, Record<string, unknown>][] = [
    ["the marker on an angle that reported itself ok", { ...delivered(), delivered: false }],
    [
      "the marker written as `delivered: true`",
      { name: "a", ok: false, text: "", toolUses: [], delivered: true },
    ],
    [
      "the marker written as a string",
      { name: "a", ok: false, text: "", toolUses: [], delivered: "false" },
    ],
    ["the marker written as 0", { name: "a", ok: false, text: "", toolUses: [], delivered: 0 }],
    [
      "the marker written as null",
      { name: "a", ok: false, text: "", toolUses: [], delivered: null },
    ],
    [
      "the marker written as an object",
      { name: "a", ok: false, text: "", toolUses: [], delivered: {} },
    ],
  ];
  for (const [name, finding] of cases) {
    const e = entry(finding);
    // `undefined` fields must not survive as own keys: JSON has no undefined,
    // and the guard reads OWN keys, so an own key holding undefined is not a
    // byte a cache file could carry.
    for (const [k, v] of Object.entries(e)) if (v === undefined) delete e[k];
    const f = (e.barrier as { findings: Record<string, unknown>[] }).findings[0];
    if (f) for (const [k, v] of Object.entries(f)) if (v === undefined) delete f[k];
    assert(isCacheEntry(e) === false, `${name} is a MISS, not a filing`);
  }
}

console.log("what the marker is allowed to look like alongside other fields:");
{
  // Older producers wrote the marker on transport and preflight shapes. The
  // cache guard keeps those entries readable; the narrower angleDegraded
  // predicate decides which failure is the child-reporting degraded verdict.
  const providerErrWithGroup = {
    ...degraded(),
    failure: "provider error mid-stream",
  };
  assert(
    isCacheEntry(entry(providerErrWithGroup)) === true,
    "a legacy provider-error marker remains a cache HIT",
  );
  const markerWithStrayFields = {
    ...degraded(),
    cost: "0.42",
    bytes: "a key no producer writes",
  };
  assert(
    isCacheEntry(entry(markerWithStrayFields)) === true,
    "unrelated stray fields remain inert when the delivery group is coherent",
  );
  assert(
    isCacheEntry(entry({ ...degraded(), extractedItems: "0" })) === false,
    "a malformed pre-filter count is a MISS even beside a marker",
  );
  assert(
    isCacheEntry(entry({ ...delivered(), extractedItems: "0" })) === false,
    "a non-numeric pre-filter count used without a marker is a MISS",
  );
  const markerWithItems = {
    ...degraded(),
    failure: "provider error mid-stream",
    toolUses: [{ kind: "edge-case", text: "x", angle: "a" }],
  };
  assert(
    isCacheEntry(entry(markerWithItems)) === true,
    "a legacy transport marker beside items remains a cache HIT",
  );
  assert(
    isCacheEntry(
      entry({ ...degraded(), toolUses: [{ kind: "edge-case", text: "x", angle: "a" }] }),
    ) === false,
    "a degraded marker beside retained items is a cache MISS",
  );
  const markerWithoutFailure = {
    name: "a",
    ok: false,
    text: "",
    toolUses: [],
    delivered: false,
  };
  assert(
    isCacheEntry(entry(markerWithoutFailure)) === false,
    "a marker without a producer failure string is a cache MISS",
  );
  assert(
    isCacheEntry(entry({ ...degraded(), failure: PLAN_KILLED_FAILURE })) === false,
    "a marker on the killed shape is a cache MISS",
  );
  assert(
    isCacheEntry(entry({ ...degraded(), failure: "hand-edited verdict" })) === false,
    "an arbitrary marker/failure pair is a cache MISS",
  );
}

console.log("the pre-filter count agrees with the finding's delivery state:");
{
  assert(
    isCacheEntry(entry({ ...delivered(), extractedItems: 0 })) === false,
    "an ok finding with retained items and a zero pre-filter count is a MISS",
  );
  assert(
    isCacheEntry(entry({ ...delivered(), extractedItems: 0, toolUses: [] })) === false,
    "an ok finding with a zero pre-filter count is a MISS even after filtering",
  );
  assert(
    isCacheEntry(entry({ ...delivered(), extractedItems: 1 })) === true,
    "an ok finding with a positive count survives post-filter emptying",
  );
  assert(
    isCacheEntry(entry({ ...delivered(), extractedItems: 0, toolUses: [], ok: false })) === true,
    "a failed zero-item finding without a marker remains a HIT",
  );
}

console.log("the group does not weaken the rest of the finding guard:");
{
  const rows: [string, Record<string, unknown>][] = [
    ["a degraded finding with no name", { ...degraded(), name: 7 }],
    ["a degraded finding whose ok is not a boolean", { ...degraded(), ok: "false" }],
    [
      "a degraded finding whose toolUses entry is malformed",
      { ...degraded(), toolUses: [{ kind: "edge-case", text: "no angle field" }] },
    ],
    ["a degraded finding whose failure is not a string", { ...degraded(), failure: 42 }],
  ];
  for (const [name, finding] of rows) {
    assert(isCacheEntry(entry(finding)) === false, `${name} is still a MISS`);
  }
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-guard`);
process.exit(exit);

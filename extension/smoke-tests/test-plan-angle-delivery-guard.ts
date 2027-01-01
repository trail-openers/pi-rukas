#!/usr/bin/env bun
/**
 * #2703 AC5 — the investigation-cache guard admits the delivery group, or
 * refuses it.
 *
 * The group is ONE claim ("this angle made reporter calls and delivered
 * nothing"), carried by `delivered` alone, so the only incoherent bytes the
 * guard can name are a marker that is not the literal `false` and a marker on an
 * angle that reported itself `ok`. The guard is the only thing between a
 * hand-edited `pi-plan-cache` file and a verbatim filing, so each of those is a
 * MISS rather than a filing whose operator line asserts a hole nobody recorded.
 *
 * The group used to carry a companion extraction count and the child's cost,
 * which no consumer read; requiring them made a genuine degraded entry whose
 * replay carried no usage a permanent MISS that re-dispatches on every confirm.
 * So a group with neither of them is asserted a HIT here — the row that keeps the
 * leak #2701 exists to close from reopening — and the rows that asserted those
 * two fields are gone with them rather than softened into rows that check
 * nothing. Extra keys left in an entry written before the collapse are inert: the
 * render sites read `ok` and `failure`.
 *
 * Absence is the other half and is a real answer: ABSENT means delivered, which
 * is exactly the pre-#2703 shape, so an entry written before the group existed
 * (and every hand-written fixture) must stay a HIT. A guard that required the
 * group would silently invalidate every cache entry on the upgrade — which
 * reads as a re-dispatched investigation, not as a broken guard.
 *
 * The table runs through the same fixture the sibling guard test uses —
 * `entry()` plus a mutation — so a row is one field, not one scenario.
 */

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
    isCacheEntry(entry({ ...degraded(), extractedItems: 3, cost: 0.42 })) === true,
    "a marker still carrying the retired companion fields is a HIT (the guard polices `delivered` alone)",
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
  // The producer writes the marker on the degraded shape, but the guard's job is
  // coherence, not a copy of the ladder: a provider-error angle that carries the
  // marker is admissible bytes (the barrier writes exactly that shape today).
  const providerErrWithGroup = {
    ...degraded(),
    failure: "provider error mid-stream",
  };
  assert(
    isCacheEntry(entry(providerErrWithGroup)) === true,
    "a marker on the provider-error shape is a HIT (the barrier writes that shape)",
  );
  const markerWithStrayFields = {
    ...degraded(),
    extractedItems: "0",
    cost: "0.42",
    bytes: "a key no producer writes",
  };
  assert(
    isCacheEntry(entry(markerWithStrayFields)) === true,
    "a marker carrying stray / mistyped `extractedItems` + `cost` bytes is a HIT — the guard polices only `delivered`, and the render never reads those fields",
  );
  const markerWithItems = {
    ...degraded(),
    toolUses: [{ kind: "edge-case", text: "x", angle: "a" }],
  };
  assert(
    isCacheEntry(entry(markerWithItems)) === true,
    "a marker beside a non-empty item list is admissible: `toolUses` is policed by its own rule, not cross-examined against the marker",
  );
  const markerWithoutFailure = {
    name: "a",
    ok: false,
    text: "",
    toolUses: [],
    delivered: false,
  };
  assert(
    isCacheEntry(entry(markerWithoutFailure)) === true,
    "the marker does not require a failure string — `failure` stays optional as it was before #2703",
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

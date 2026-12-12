#!/usr/bin/env bun
/**
 * #2940 fix wave (A4) — the compact description never exceeds its byte budget.
 *
 * The lens (error-handling, MEDIUM) found `planFiledBodies` could return a
 * description still over the budget after its SINGLE shed: it chose the parts,
 * added the wrapper's bytes to the estimate, and if the estimate did not fit it
 * dropped the scope section — once. A body whose spec block, criteria or pointer
 * alone were over the limit, or whose provenance wrapper/disclosures were large,
 * filed a description the transport had already refused, and the retry would be
 * refused for the same reason.
 *
 * The invariant this file pins: the UTF-8 byte length of the description a filing
 * returns is at most the budget, at the extremes the compact path can be handed
 * (criteria at the clip, a huge problem string, a block near its ceiling, multi-byte
 * text, a wide provenance wrapper). When the parts cannot be made to fit, the
 * filing says so and refuses rather than sending an over-budget description.
 */
import { blockCriteriaCeiling, blockIsShape,
  COMPACT_CRITERIA_MAX,
  DEFAULT_PLAN_BODY_BYTES,
  DRAFTED_BLOCK_CEILING,
  planFiledBodies,
  utf8Bytes,
} from "../src/plan-body-budget.ts";
import { blockCriteriaTexts, bulletText, criteriaBullets } from "../src/plan-body-readers.ts";
import { overflowMarker } from "../src/forge-overflow.ts";
import { PROVENANCE_MARKER_PREFIX } from "../src/plan-provenance.ts";
import type { PiSpec } from "../src/lean/spec.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

const MARKER = overflowMarker();
const BUDGET = 1200;

function body(opts: {
  criteria?: number;
  criterionBytes?: number;
  problemBytes?: number;
  /** The block's criteria count when it differs from the section's. */
  blockCriteria?: number;
  scopeBytes?: number;
  fillerBytes?: number;
  multiByte?: boolean;
  provenance?: boolean;
  noteBytes?: number;
}): string {
  const ch = opts.multiByte ? "字" : "x";
  const word = ch.repeat(Math.max(1, Math.floor((opts.criterionBytes ?? 60) / (opts.multiByte ? 3 : 1))));
  const criteria = Array.from({ length: opts.criteria ?? 8 }, (_, i) => ({
    id: `AC${String(i + 1)}`,
    text: `Criterion ${String(i + 1)} ${word}`,
    verify: "test" as const,
  }));
  const spec: PiSpec = {
    problem: `P ${(opts.multiByte ? "字" : "p").repeat(opts.problemBytes ?? 40)}`,
    // ONE source for both carriers: the block's criteria are the section's OWN first
    // criteria, so a row that compares them asks the shed a question instead of asking
    // two separately written fixtures to agree.
    criteria: criteria.slice(0, opts.blockCriteria ?? DRAFTED_BLOCK_CEILING),
    size: "M",
  };
  const lines = [
    "## Spec (pi-spec v1)",
    "",
    "```pi-spec v1",
    JSON.stringify(spec, null, 2),
    "```",
    "",
    "## Context & motivation",
    "",
    (opts.multiByte ? "字" : "s").repeat(opts.scopeBytes ?? 200),
    "",
    "## Acceptance criteria",
    "",
    ...criteria.map((c) => `- ${c.text}`),
    "",
    "## References",
    "",
    "- r".repeat(opts.fillerBytes ?? 300),
  ];
  let text = lines.join("\n");
  if (opts.provenance) {
    text = `_commissioned by the operator for ${"o".repeat(120)}_\n\n${text}\n\n${PROVENANCE_MARKER_PREFIX} v1 {"at":"now"}${
      opts.noteBytes ? `\n\n${"n".repeat(opts.noteBytes)}` : ""
    }`;
  }
  return text;
}

/** Every row this file runs: the extremes the compact path can be handed. */
const rows: { name: string; body: string }[] = [
  { name: "ordinary over-budget body", body: body({}) },
  {
    name: "criteria each the size of the whole clip",
    body: body({ criteria: 12, criterionBytes: Math.floor(BUDGET / COMPACT_CRITERIA_MAX) + 40 }),
  },
  { name: "huge problem string", body: body({ problemBytes: 3000, criteria: 12 }) },
  {
    name: "a block near its ceiling with wide criteria",
    body: body({ criteria: DRAFTED_BLOCK_CEILING, criterionBytes: 220 }),
  },
  { name: "multi-byte text throughout", body: body({ multiByte: true, criteria: 12, criterionBytes: 200 }) },
  { name: "provenance wrapper", body: body({ provenance: true, criteria: 12 }) },
  {
    name: "provenance wrapper plus a wide disclosure",
    body: body({ provenance: true, criteria: 12, noteBytes: 900 }),
  },
  {
    name: "multi-byte criteria at the clip, with provenance",
    body: body({ multiByte: true, criteria: 12, criterionBytes: 400, provenance: true }),
  },
  {
    name: "worst case: everything wide at once",
    body: body({
      criteria: 12,
      criterionBytes: 500,
      problemBytes: 4000,
      scopeBytes: 3000,
      fillerBytes: 3000,
      multiByte: true,
      provenance: true,
      noteBytes: 1500,
    }),
  },
];

for (const row of rows) {
  assert(utf8Bytes(row.body) > BUDGET, `${row.name}: the input is over the budget`);
  const out = planFiledBodies(row.body, MARKER, BUDGET);
  if (out.body !== undefined) {
    assert(
      utf8Bytes(out.body) <= BUDGET,
      `${row.name}: the description is within ${String(BUDGET)} bytes (${String(utf8Bytes(out.body))})`,
    );
  } else {
    // The honest alternative to filing an over-budget description: say so, and let
    // the caller report it rather than send bytes the transport already refused. The
    // refusal is asserted, not waved through: an arm that only prints "refused" proves
    // nothing about the two numbers the operator acts on.
    assert(
      out.minimumBytes > out.budgetBytes,
      `${row.name}: nothing fits — the budget is refused (${String(out.minimumBytes)} > ${String(out.budgetBytes)}) rather than exceeded`,
    );
  }
}

// The pointer line states the truth about what moved, including when nothing did.
{
  // Five criteria drafted: none move, so the pointer must not claim any did.
  const five = body({ criteria: COMPACT_CRITERIA_MAX, criterionBytes: 40, fillerBytes: 2000 });
  const out = planFiledBodies(five, MARKER, BUDGET);
  assert(out.body !== undefined, "the five-criterion body still files");
  assert(
    out.criteriaMoved === 0,
    `no criteria moved when the draft carried five (${String(out.criteriaMoved)})`,
  );
  assert(
    out.body === undefined || !out.body.includes("0 acceptance criteria"),
    `the pointer never says "0 acceptance criteria" (${String(out.body?.slice(-160))})`,
  );
}

// The default budget is the one the module documents, and every row above is over it
// at the documented default too — the invariant is not a small-budget artifact.
{
  const out = planFiledBodies(body({ criteria: 12, criterionBytes: 900 }), MARKER, DEFAULT_PLAN_BODY_BYTES);
  assert(
    out.body === undefined || utf8Bytes(out.body) <= DEFAULT_PLAN_BODY_BYTES,
    `the default budget holds too (${String(out.body === undefined ? "refused" : utf8Bytes(out.body))})`,
  );
}

// The proof the invariant cannot be broken from the other side: a budget so small
// that no description this module could honestly file fits it. The answer is a
// refusal naming both numbers, never an over-budget description.
{
  // Narrowed to the refusal arm before the numbers are read: `FiledBodies` is the
  // union, and the two measurements exist only where the compaction REFUSED. An
  // `as` over the union would let the row pass while reading fields off a body.
  const out = planFiledBodies(body({ criteria: 12, criterionBytes: 300 }), MARKER, 40);
  const refusal = out.body === undefined ? out : undefined;
  assert(
    refusal !== undefined && refusal.budgetBytes === 40,
    `an absurd budget is refused, not exceeded (${String(refusal?.budgetBytes)} vs ${String(
      refusal?.minimumBytes,
    )})`,
  );
  assert(
    refusal !== undefined && refusal.overflow === undefined,
    "a refused compaction hands the caller no overflow either — nothing files",
  );
  assert(
    refusal !== undefined && refusal.minimumBytes > refusal.budgetBytes,
    "the refusal names the smallest description and the budget it did not fit",
  );
}

// ---------------------------------------------------------------- #2976 AC1
//
// The shed stops at the WIDEST level whose block still carries a criterion with words,
// and that level's description carries the same bullets under the criteria heading. Two
// readings of one contract: the machine fence and the section beside it agree as a COUNT,
// and each bullet's oneLine-normalised text is a PREFIX of the block criterion it came
// from. A drafted block already narrower than its section is not asserted equal — the
// drafter wrote that, and the shed adds no criteria it was not given.

/** A fixture whose block criteria ARE its first `kept` bullets, measured before it is sent. */
function shedFixture(criteria: number, criterionBytes: number, scopeBytes: number): string {
  return body({ criteria, criterionBytes, scopeBytes, fillerBytes: 1200 });
}

/** The fixture's own section bullets, from the SAME `body()` block — never a second list. */
function fixtureBullets(source: string, kept: number): string[] {
  return criteriaBullets(source)
    .slice(0, kept)
    .map((b) => oneLine(bulletText(b)));
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

for (const row of [
  { name: "narrowed to one criterion", criteria: 12, criterionBytes: 341, budget: 1200 },
  { name: "narrowed to three", criteria: 12, criterionBytes: 341, budget: 2600 },
  { name: "widest level kept", criteria: 7, criterionBytes: 200, budget: 3000 },
]) {
  const source = shedFixture(row.criteria, row.criterionBytes, 1500);
  const out = planFiledBodies(source, MARKER, row.budget);
  assert(out.body !== undefined, `${row.name}: a criterion-carrying level fits the budget`);
  if (out.body === undefined) continue;
  const inBlock = blockCriteriaTexts(out.body) ?? [];
  const bullets = criteriaBullets(out.body).map((b) => oneLine(bulletText(b)));
  const expected = fixtureBullets(source, bullets.length);
  const bytesOf = (s: string) => String(utf8Bytes(s));
  const fixture = `block ${bytesOf(JSON.stringify(inBlock))}B / scope ${bytesOf(sectionBytesOf(source, "## Context & motivation"))}B / criteria ${bytesOf(bullets.join("\n"))}B`;
  assert(
    utf8Bytes(out.body) <= row.budget,
    `${row.name}: the description measures ${bytesOf(out.body)}B at budget ${String(row.budget)} [fixture ${fixture}]`,
  );
  assert(
    inBlock.length >= 1,
    `${row.name}: the accepted level's block carries at least one criterion with words (${String(inBlock.length)}) [fixture ${fixture}]`,
  );
  assert(
    inBlock.length === bullets.length,
    `${row.name}: block and section carry the same criteria COUNT (${String(inBlock.length)} vs ${String(bullets.length)}) [fixture ${fixture}]`,
  );
  assert(
    bullets.length > 0 &&
      bullets.every((b, i) => oneLine(inBlock[i] ?? "").startsWith(b) && b === expected[i]),
    `${row.name}: every kept bullet is the drafted bullet, a prefix of its block criterion [fixture ${fixture}]`,
  );
}

// AC1, the pointer's count: on the COMPACTED level the number the pointer line states
// equals the criteria the section actually dropped — measured against the drafted count,
// not taken from the widest level.
{
  const source = shedFixture(12, 341, 1500);
  const draftedCount = criteriaBullets(source).length;
  const out = planFiledBodies(source, MARKER, 1200);
  assert(out.body !== undefined, "the equality fixture files");
  if (out.body !== undefined) {
    const kept = criteriaBullets(out.body).length;
    const pointer = /marked `[^`]*`; (\d+) acceptance criteria and the remaining sections are there\./
      .exec(out.body)
      ?.at(1);
    const fixture = `block ${String(utf8Bytes(JSON.stringify(blockCriteriaTexts(out.body) ?? [])))}B / scope ${String(utf8Bytes(sectionBytesOf(source, "## Context & motivation")))}B / criteria ${String(utf8Bytes(out.body.split("## Acceptance criteria")[1] ?? ""))}B`;
    assert(
      kept < Math.min(draftedCount, COMPACT_CRITERIA_MAX),
      `the equality row drives a NARROWED level (${String(kept)} kept of ${String(draftedCount)}) [fixture ${fixture}]`,
    );
    assert(
      pointer !== undefined && Number(pointer) === draftedCount - kept,
      `the pointer's moved count equals the criteria dropped (${String(pointer)} vs ${String(draftedCount - kept)}) [fixture ${fixture}]`,
    );
  }
}

// The under-budget arm is the OTHER arm and keeps its own contract: the same string back,
// criteriaMoved 0 — the equality above is a property of the COMPACTED level only.
{
  const source = body({ criteria: 3, criterionBytes: 40, scopeBytes: 20, fillerBytes: 20 });
  const out = planFiledBodies(source, MARKER, DEFAULT_PLAN_BODY_BYTES);
  assert(
    out.body === source && out.criteriaMoved === 0,
    `regression-only: an under-budget description is filed UNCHANGED (same string, criteriaMoved ${String(out.criteriaMoved)})`,
  );
}

// The shed lowers the block's ceiling as it walks and MUST put it back on every path,
// refusal included — a filing that left it at the shed's bottom would silently empty the
// block of every LATER filing in the process, which is a different body's contract. The
// refusal path is the one a `finally` can lose without any single-body row noticing.
{
  const source = body({ criteria: 12, criterionBytes: 300, scopeBytes: 1500, fillerBytes: 1200 });
  assert(blockCriteriaCeiling() === COMPACT_CRITERIA_MAX, `the ceiling starts at the cap (${String(blockCriteriaCeiling())})`);
  const refused = planFiledBodies(source, MARKER, 30);
  assert(refused.body === undefined, "the tiny budget is refused");
  assert(
    blockCriteriaCeiling() === COMPACT_CRITERIA_MAX,
    `the refused shed restored the ceiling to the cap (${String(blockCriteriaCeiling())})`,
  );
  // And the next filing really is unaffected: a body that fits now keeps the cap's criteria
  // in its block, which a leaked 0 would have emptied.
  const fits = planFiledBodies(body({ criteria: 12, criterionBytes: 120, scopeBytes: 300, fillerBytes: 1500 }), MARKER, DEFAULT_PLAN_BODY_BYTES);
  assert(fits.body !== undefined, "the following filing files");
  const kept = fits.body === undefined ? [] : (blockCriteriaTexts(fits.body) ?? []);
  assert(
    kept.length === COMPACT_CRITERIA_MAX,
    `the next filing's block still carries the cap's criteria (${String(kept.length)})`,
  );
}

import { levelIsContract } from "../src/plan-body-level.ts";
import { type BlockFits, levelIsContract as shedLevelIsContract } from "../src/plan-body-shed.ts";

/** The budget module's own block reading, so the predicate is asked as the shed asks it. */
const fitsAsTheShedDoes: BlockFits = (description) => blockIsShape(description) && (blockCriteriaTexts(description) ?? []).length <= blockCriteriaCeiling();

// The shed's contract predicate is the floor that an emptied block must not pass. Shape
// alone is what let `"criteria":[]` be filed the first time, so this asks the predicate
// directly: a description that READS BACK as a block but carries no criterion with words is
// not a contract, and a predicate that accepted it would shed the block away and file the
// pointer line as the ticket's whole contract.
{
  const withCriterion = '## Spec (pi-spec v1)\n\n```pi-spec v1\n{"problem":"P","criteria":[{"id":"AC1","text":"a criterion with words","verify":"test"}],"size":"M"}\n```\n\n## Acceptance criteria\n\n- a criterion with words\n';
  const emptied = '## Spec (pi-spec v1)\n\n```pi-spec v1\n{"problem":"P","criteria":[],"size":"M"}\n```\n\n## Acceptance criteria\n\n- a criterion with words\n';
  assert(
    shedLevelIsContract(withCriterion, true, fitsAsTheShedDoes) === true,
    "a block carrying a criterion with words IS a contract the shed may hand over",
  );
  assert(
    shedLevelIsContract(emptied, true, fitsAsTheShedDoes) === false,
    "an emptied block is NOT, however well its shape round-trips — the AC-named mutant",
  );
  assert(
    levelIsContract(emptied, true, fitsAsTheShedDoes) === false,
    "the budget module's thin wrapper answers the same (one predicate, not two)",
  );
}

// ---------------------------------------------------------------- #2976 AC2
//
// The refusal names the MEASURED bytes of the smallest criterion-carrying description this
// filing could assemble — not a constant. The old shape hard-coded `MINIMUM_COMPACT_BODY_BYTES`
// (240) here, which told the operator to raise the knob above a size no description of
// theirs had ever been.
{
  const source = body({ criteria: 12, criterionBytes: 300, scopeBytes: 1500, fillerBytes: 1200 });
  const out = planFiledBodies(source, MARKER, 40);
  assert(out.body === undefined, "an absurd budget is refused");
  if (out.body !== undefined) {
    console.error("✗ AC2: an absurd budget must refuse");
    exitCode = 1;
  } else {
    const inBlock = blockCriteriaTexts(source) ?? [];
    const fixture = `block ${String(utf8Bytes(JSON.stringify(inBlock)))}B / scope ${String(utf8Bytes(sectionBytesOf(source, "## Context & motivation")))}B / criteria ${String(utf8Bytes(source.split("## Acceptance criteria")[1] ?? ""))}B`;
    assert(
      out.minimumBytes !== 240 && out.minimumBytes !== DEFAULT_PLAN_BODY_BYTES,
      `the refusal's minimumBytes is a measurement, not the old 240 constant or the 4000 budget (${String(out.minimumBytes)}) [fixture ${fixture}]`,
    );
    assert(
      out.minimumBytes <= utf8Bytes(source) && out.minimumBytes > out.budgetBytes,
      `the measured minimum sits between the budget and the drafted body (${String(out.minimumBytes)}) [fixture ${fixture}]`,
    );
  }
}

// The emptied block is a FITTING SHAPE and a NON-contract: the shed's floor asks both
// tests because shape alone is what let `"criteria":[]` be filed. This row pins the shape
// the guard rejects, so the guard cannot be deleted without the row beside it going stale.
{
  const emptied = '## Spec (pi-spec v1)\n\n```pi-spec v1\n{"problem":"P","criteria":[],"size":"M"}\n```\n';
  assert(
    blockIsShape(emptied) === true,
    "an emptied block IS a fitting shape — which is why the criterion test is asked too",
  );
  assert(
    (blockCriteriaTexts(emptied) ?? ["x"]).every((c) => c.trim() === ""),
    "the same block carries no criterion with words, so it is not a contract",
  );
}

/** One `## ` section of a body, heading included — the row measures the parts it names. */
function sectionBytesOf(body: string, heading: string): string {
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.trim() === heading);
  if (at < 0) return "";
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);

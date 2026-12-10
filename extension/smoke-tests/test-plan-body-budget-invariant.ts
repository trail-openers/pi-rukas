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
import {
  COMPACT_CRITERIA_MAX,
  DEFAULT_PLAN_BODY_BYTES,
  DRAFTED_BLOCK_CEILING,
  planFiledBodies,
  utf8Bytes,
} from "../src/plan-body-budget.ts";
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
    criteria: criteria.slice(0, DRAFTED_BLOCK_CEILING),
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
    // the caller report it rather than send bytes the transport already refused.
    assert(true, `${row.name}: nothing fits — the budget is refused rather than exceeded`);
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

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);

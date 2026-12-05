#!/usr/bin/env bun
/**
 * plan-pi-spec — the drafted /plan spec filed as a `pi-spec v1` block (#1883).
 *
 * The design this pins is SMALL and every assertion is one way it could silently
 * fail:
 *
 *   - the MAPPER is the only place a bound exists: `problem` is the TITLE clipped
 *     to `PI_SPEC_PROBLEM_MAX_CHARS` (never body prose), at most
 *     `PI_SPEC_MAX_CRITERIA` criteria are embedded at `PI_SPEC_CRITERION_MAX_CHARS`
 *     each, `size` counts the ORIGINAL criteria, there is no `scope`, and
 *     every run of ≥3 backticks/tildes is neutralised in problem and text. Every
 *     criterion is `verify: "test"` with no command, whatever its backticked span
 *     says: a command in drafted prose is text for a reviewer, never a check the
 *     executor runs.
 *   - the section is BOUNDED BY CONSTRUCTION: the worst-case render (the criterion
 *     ceiling times the criterion bound, plus a title at its own bound) is asserted
 *     under `PI_SPEC_SECTION_MAX_CHARS`,
 *     so a widened bound fails here rather than at the forge.
 *   - PLACEMENT: the section sits at the TOP of the filed body — under the
 *     provenance italic line, above every drafted section — so prose below cannot
 *     open a fence that swallows it. The provenance marker stays last.
 *   - READ-BACK: `parsePiSpec(filedBody)` must be ok and deep-equal the embedded
 *     spec; a forced failure files WITHOUT the block and WITH one plain
 *     disclosure line.
 *   - the READINESS NOTE: a spec failing a rule other than `size L` still files,
 *     with the rules on one plain line under the block.
 *   - the EXCLUSIONS: an epic, a spike and a zero-criteria draft get no block AND
 *     no line — their filed bodies are byte-identical to the pre-#1883 render.
 * The last two groups are driven end-to-end through `runPlanPipeline` with the
 * shared /plan stubs; those live in `test-plan-pi-spec-filing.ts` (the file-size
 * cap split them). Both share `lib/plan-pi-spec-fixture.ts`.
 */
import { type PiSpec, parsePiSpec, readiness } from "../src/lean/spec.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import { oneLine, sectionBullets } from "../src/plan-pi-spec-text.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_EXAMPLE_INFO,
  PI_SPEC_HEADING,
  PI_SPEC_MAX_CRITERIA,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_OMISSION_PREFIX,
  PI_SPEC_PROBLEM_MAX_CHARS,
  PI_SPEC_READINESS_PREFIX,
  PI_SPEC_SECTION_MAX_CHARS,
  neutraliseFenceRuns,
  piSpecFromDraft,
  piSpecReservation,
  placePiSpecSection,
  renderPiSpecSection,
} from "../src/plan-pi-spec.ts";
import { AC_FALLBACK, BODY_BUDGET } from "../src/plan-validate.ts";
import { assert, draftBody, draftBodyWithDescriptor, mustSpec, specExit } from "./lib/plan-pi-spec-fixture.ts";

// ------------------------------------------------------------------ the mapper

{
  const spec = piSpecFromDraft({
    type: "feature",
    title: "  add   a pi-spec   block  ",
    body: draftBodyWithDescriptor(
      [
        "the parser rejects a malformed token",
        "the suite passes when `bun test extension/smoke-tests` exits 0",
        "`./scripts/verify.sh` is green",
        "the gov file is mentioned but is not a command",
      ],
      "give   the oracle  the issue text",
    ),
  });
  assert(!!spec && spec.criteria.length === 4, "mapper: one criterion per bullet, in order");
  assert(
    spec?.criteria[0]?.verify === "test" && spec?.criteria[0]?.id === "AC1",
    "mapper: ids are positional AC1.. and every criterion is verify test",
  );
  assert(
    spec?.criteria[1]?.verify === "test" && spec?.criteria[1]?.command === undefined,
    "mapper: a backticked runner command is prose, not a command criterion",
  );
  assert(
    spec?.criteria[2]?.verify === "test" && spec?.criteria[2]?.command === undefined,
    "mapper: a ./scripts/ span is prose too, not a command criterion",
  );
  assert(
    spec?.criteria[3]?.verify === "test" && spec?.criteria[3]?.command === undefined,
    "mapper: a span that merely starts with runner letters is not a command",
  );
  // The problem is the draft's own statement of the problem — the `Descriptor:`
  // line of `## Context & motivation` — not the clipped title, and whitespace is
  // collapsed the same way the title used to be.
  assert(
    spec?.problem === "give the oracle the issue text",
    `mapper: problem is the Descriptor line, prefix stripped and whitespace-collapsed (got ${JSON.stringify(spec?.problem)})`,
  );
  assert(
    spec?.problem !== "add a pi-spec block",
    "mapper: problem is NOT the title when the draft states a descriptor",
  );
  assert(spec?.scope === undefined, "mapper: the block carries NO scope at all");
  assert(!("scope" in (spec ?? {})), "mapper: `scope` is not even a key of the embedded object");
}

{
  // At most 12 criteria are embedded, and `size` counts the ORIGINAL set — so a
  // 13-criterion plan is honestly L while carrying twelve rows.
  const thirteen = piSpecFromDraft({
    type: "feature",
    title: "t",
    body: draftBody(Array.from({ length: 13 }, (_, i) => `criterion ${i + 1}`)),
  });
  assert(
    (thirteen?.criteria.length ?? 0) === PI_SPEC_MAX_CRITERIA,
    `mapper: at most ${PI_SPEC_MAX_CRITERIA} criteria are embedded (got ${thirteen?.criteria.length})`,
  );
  assert(thirteen?.size === "L", `mapper: 13 original criteria is L (got ${thirteen?.size})`);
  assert(
    thirteen?.criteria[11]?.id === "AC12" && thirteen?.criteria[11]?.text === "criterion 12",
    "mapper: the embedded set is the FIRST twelve, in order, with positional ids",
  );
  assert(
    piSpecFromDraft({ type: "feature", title: "t", body: draftBody(Array(3).fill("c")) })?.size ===
      "S",
    "mapper: 3 criteria is S",
  );
  assert(
    piSpecFromDraft({ type: "feature", title: "t", body: draftBody(Array(4).fill("c")) })?.size ===
      "M",
    "mapper: 4 criteria is M (S is 3 or fewer)",
  );
  assert(
    piSpecFromDraft({ type: "feature", title: "t", body: draftBody(Array(8).fill("c")) })?.size ===
      "M",
    "mapper: 8 criteria is M",
  );
  assert(
    piSpecFromDraft({ type: "feature", title: "t", body: draftBody(Array(9).fill("c")) })?.size ===
      "L",
    "mapper: 9 criteria is L",
  );
}

{
  // An over-long bullet is NEVER cut: a criterion the block cannot carry whole is
  // one lean would build and test against half a sentence, so the whole block is
  // left out and the filed body says why. `piSpecFromDraft` still maps it at the
  // bound; only `placePiSpecSection` decides.
  const overLong = `criterion ${"x".repeat(3_000)}`;
  const spec = piSpecFromDraft({
    type: "feature",
    title: "t",
    body: draftBody([overLong]),
  });
  assert(
    (spec?.criteria[0]?.text.length ?? 0) === PI_SPEC_CRITERION_MAX_CHARS,
    `mapper: criterion text is bounded at ${PI_SPEC_CRITERION_MAX_CHARS} (got ${spec?.criteria[0]?.text.length})`,
  );
  const refused = placePiSpecSection(draftBody([overLong]), "feature", "t");
  assert(
    refused.spec === undefined &&
      !refused.body.includes(PI_SPEC_HEADING) &&
      refused.body.includes(PI_SPEC_OMISSION_PREFIX) &&
      (refused.omitted ?? "").includes("AC1") &&
      (refused.omitted ?? "").includes(`(${overLong.length} chars)`),
    `over-long criterion: the block is omitted, disclosed, and the reason names AC1 and its ${overLong.length} chars (got ${JSON.stringify(refused.omitted)})`,
  );
  // The clip never decides what a criterion is: a span past it is prose as well.
  const late = piSpecFromDraft({
    type: "feature",
    title: "t",
    body: draftBody([`${"y".repeat(400)} then \`bun test extension/smoke-tests\``]),
  });
  assert(
    late?.criteria[0]?.verify === "test" && late?.criteria[0]?.command === undefined,
    "mapper: a runner span past the text clip is prose too, never a command",
  );
}

// Fence neutralisation at the run lengths that actually fence: 3, 4 and 8.
for (const len of [3, 4, 8]) {
  const run = "`".repeat(len);
  const neutral = neutraliseFenceRuns(`before ${run}mid${run} after`);
  assert(
    !/(`{3,}|~{3,})/.test(neutral) && neutral.includes("before") && neutral.includes("mid"),
    `neutralise: a run of ${len} backticks no longer fences and the text survives`,
  );
  const tildes = neutraliseFenceRuns(`a ${"~".repeat(len)} b`);
  assert(!/(`{3,}|~{3,})/.test(tildes), `neutralise: a run of ${len} tildes no longer fences`);
  assert(
    neutraliseFenceRuns("`` keep `single` ``") === "`` keep `single` ``",
    "neutralise: runs shorter than 3 are left byte-identical (a lone backtick cannot fence)",
  );
  const inSpec = piSpecFromDraft({
    type: "feature",
    title: `title with ${run}fence${run}`,
    body: draftBody([`criterion ${"~".repeat(len)} tail`, "ok `bun test` runs"]),
  });
  assert(
    !/(`{3,}|~{3,})/.test(inSpec?.problem ?? "") &&
      !/(`{3,}|~{3,})/.test(inSpec?.criteria[0]?.text ?? ""),
    `neutralise: runs of ${len} are neutralised in BOTH problem and criterion text`,
  );
}

{
  const withTildeFence = piSpecFromDraft({
    type: "feature",
    title: "t",
    body: draftBody(["~~~ not a fence ~~~"]),
  });
  assert(
    withTildeFence?.criteria[0]?.text === "˜˜˜ not a fence ˜˜˜",
    `mapper: a tilde-fenced bullet is kept, with its fences turned into look-alikes (got ${JSON.stringify(withTildeFence?.criteria[0]?.text)})`,
  );
}

// An epic's criteria belong to its sub-issues and a spike's criteria slot is the
// Expected deliverable, so neither gets a block.
for (const excluded of ["epic", "spike"] as const) {
  assert(
    piSpecFromDraft({ type: excluded, title: "t", body: draftBody(["a"]) }) === undefined,
    `mapper: a ${excluded} gets no spec`,
  );
}
assert(
  piSpecFromDraft({ type: "feature", title: "t", body: draftBody(["   "]) }) === undefined,
  "mapper: zero criteria means no spec (an empty bullet is not a criterion)",
);
assert(
  piSpecFromDraft({ type: "feature", title: "t", body: "## Context\n\n- prose only\n" }) ===
    undefined,
  "mapper: no Acceptance criteria section means no spec",
);

// ------------------------------------- the section is bounded by construction

{
  const worst = mustSpec(
    piSpecFromDraft({
      type: "feature",
      title: "z".repeat(500),
      body: draftBody(
        Array.from({ length: 14 }, () => `${"q".repeat(199)} \`bun run smoke-tests/x\``),
      ),
    }),
    "bound: worst",
  );
  assert(
    worst.criteria.length === PI_SPEC_MAX_CRITERIA && worst.size === "L",
    "bound: the worst case embeds the cap and reports L",
  );
  const section = renderPiSpecSection(worst);
  assert(
    section.length < PI_SPEC_SECTION_MAX_CHARS,
    `bound: the WORST-CASE rendered section fits the asserted ceiling (${section.length} < ${PI_SPEC_SECTION_MAX_CHARS})`,
  );
  // The reservation is a CONSTANT: the ceiling the section can ever reach, plus
  // the omission line. No render is measured, so it cannot under-count.
  const worstBody = draftBody(
    Array.from({ length: 14 }, () => `${"q".repeat(199)} \`bun run smoke-tests/x\``),
  );
  const worstTitle = "z".repeat(500);
  assert(
    piSpecReservation("feature") ===
      PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS,
    "bound: the reservation is the fixed ceiling + the omission line, never a measurement",
  );
  assert(
    piSpecFromDraft({ type: "feature", body: worstBody, title: worstTitle })?.criteria.length ===
      PI_SPEC_MAX_CRITERIA,
    "bound: the worst body still maps to the embedded cap",
  );
  assert(
    section.length < BODY_BUDGET / 4,
    `bound: the block can never eat a quarter of the body budget (${section.length})`,
  );
}

// ------------------------------------------------- render + the readiness note

{
  const spec = mustSpec(
    piSpecFromDraft({
      type: "feature",
      title: "t",
      body: draftBody(["a", "b"]),
    }),
    "render: two criteria",
  );
  const section = renderPiSpecSection(spec);
  assert(
    section.startsWith(`${PI_SPEC_HEADING}\n\n\`\`\`pi-spec v1\n`),
    "render: the section carries the heading and the exact info string",
  );
  assert(
    !section.includes(PI_SPEC_READINESS_PREFIX),
    "render: a ready spec carries no readiness line",
  );
  // A duplicate id is the rule a DRAFTED spec can really fail: the mapper
  // numbers ids positionally, so a hand-edited issue is the carrier, and the
  // operator must still be told.
  const broken: PiSpec = {
    problem: "p",
    criteria: [
      { id: "AC2", text: "duplicated id", verify: "test" },
      { id: "AC2", text: "duplicated id again", verify: "test" },
    ],
    size: "S",
  };
  const withNote = renderPiSpecSection(broken);
  assert(
    withNote.includes(PI_SPEC_READINESS_PREFIX) &&
      (withNote.split(PI_SPEC_READINESS_PREFIX)[1]?.trim().length ?? 0) > 0,
    "render: a failed rule is disclosed on one plain line under the block",
  );
  assert(!withNote.includes("\n## "), "render: the readiness note is a plain line, not a heading");
  const tooBig = mustSpec(
    piSpecFromDraft({
      type: "feature",
      title: "t",
      body: draftBody(Array(14).fill("c")),
    }),
    "readiness: fourteen criteria",
  );
  // `size L` IS in the note: the operator is the one who decides to split, and
  // silence on the one rule that says "this is too big for one run" hid the fix.
  const tooBigNote = renderPiSpecSection(tooBig);
  assert(
    tooBig.size === "L" &&
      tooBigNote.includes(PI_SPEC_READINESS_PREFIX) &&
      tooBigNote.includes("split it"),
    "readiness note: size L is reported — the operator sees 'split it'",
  );
  // The note itself is bounded: three rules, each clipped, so the section's width
  // never becomes a function of how broken the spec is.
  const veryBroken: PiSpec = {
    problem: "p",
    criteria: [
      { id: "AC2", text: "a", verify: "command" as const },
      { id: "AC2", text: "b", verify: "command" as const },
      { id: "AC2", text: "c", verify: "command" as const },
      { id: "AC2", text: "d", verify: "command" as const },
    ],
    size: "L",
  };
  const brokenNote = renderPiSpecSection(veryBroken);
  const noteLine =
    brokenNote.split(PI_SPEC_READINESS_PREFIX)[1]?.trim().split("\n")[0]?.trim() ?? "";
  assert(
    noteLine.split(";").length <= 3 &&
      noteLine.length <= 3 * 120 + 2 * 2 &&
      brokenNote.length <= PI_SPEC_SECTION_MAX_CHARS,
    `render: the note carries at most 3 clipped rules (${noteLine.split(";").length})`,
  );
}

// ---------------------------------------- the placed body: top, round-trip, order

{
  const plain = draftBody(["a", "b", "c"]);
  const body = placePiSpecSection(plain, "feature", "add the block").body;
  const parsed = parsePiSpec(body);
  assert(parsed.ok === true, "body: the filed body carries a parseable block");
  if (parsed.ok) {
    assert(readiness(parsed.spec).length === 0, "body: the filed spec passes readiness");
    assert(
      JSON.stringify(parsed.spec) ===
        JSON.stringify(piSpecFromDraft({ type: "feature", body: plain, title: "add the block" })),
      "body: what the mapper built is exactly what the parser reads back",
    );
  }
  assert(
    body.startsWith(`${PI_SPEC_HEADING}\n`),
    "placement: the section is the FIRST thing in the body",
  );
  // AC2: the block and the prose say the same thing. For an UN-COMPACTED filing
  // every criterion's text equals its surviving bullet after the mapper's own
  // one-line collapsing; bullets `sectionBullets` drops are the stated exception.
  const parsedSpec = parsed.ok ? parsed.spec : undefined;
  const proseBullets = sectionBullets(plain, "Acceptance criteria").map((b) =>
    neutraliseFenceRuns(oneLine(b)),
  );
  assert(
    proseBullets.length === 3 &&
      (parsedSpec?.criteria.length ?? 0) === proseBullets.length &&
      proseBullets.every((b, i) => parsedSpec?.criteria[i]?.text === b),
    `body: each criteria[i].text equals its surviving prose bullet, one-line collapsed (got ${JSON.stringify(parsedSpec?.criteria.map((c) => c.text))})`,
  );
  assert(
    body.indexOf(PI_SPEC_HEADING) < body.indexOf("## Acceptance criteria") &&
      body.indexOf(PI_SPEC_HEADING) < body.indexOf("## Out of scope"),
    "placement: the block sits ABOVE every drafted section, so prose below cannot fence it",
  );
  // A body that already carries a `pi-spec v1` block — OURS or someone else's —
  // is re-placed, not adopted: the info string of the block that was there is
  // renamed first, so the FILED body (what `finalDraftBody` hands the forge) has
  // exactly one block and it is the one we rendered.
  // A body that already carries a `pi-spec v1` block has that block's HEADING left
  // where the draft put it (it is prose) and its FENCE renamed to an example, so the
  // FILED body carries exactly one block a reader can parse — ours.
  const refiled = finalDraftBody(
    body,
    [],
    [],
    undefined,
    [],
    undefined,
    { risk: undefined, sourceIssue: undefined },
    { type: "feature", title: "add the block" },
  );
  const refiledParsed = parsePiSpec(refiled);
  const openingFences = refiled
    .split("\n")
    .filter((l) => /^ {0,3}(`{3,}|~{3,})\s*pi-spec v1\s*$/.test(l)).length;
  assert(
    refiledParsed.ok === true &&
      refiled.includes(PI_SPEC_EXAMPLE_INFO) &&
      openingFences === 1 &&
      JSON.stringify(refiledParsed.spec) ===
        JSON.stringify(
          piSpecFromDraft({ type: "feature", body: refiled, title: "add the block" }),
        ) &&
      body.length > plain.length,
    `body: re-filing a body that already carries a block leaves exactly one OPENING fence — ours (${openingFences})`,
  );
}
// ------------------------------------------- the drafter's AC placeholder is not a criterion
//
// `plan-draft.ts` renders `- <AC_FALLBACK>` into `## Acceptance criteria` when
// NO source (operator directive, operator outcome heading, angle items) produced
// an outcome, and `validateDraft` halts such a plan over the same string. The
// mapper is the third reader of that one line, and until it read `AC_FALLBACK`
// itself it filtered on a hand-written `"(fallback"` prefix that the drafter
// never renders: the placeholder would have become `AC1`, the spec would have
// mapped, and the issue would have filed with a machine contract whose only
// criterion instructs somebody to go and find the criteria.
{
  const placeholderBody = draftBody([AC_FALLBACK]);
  assert(
    placeholderBody.includes(`## Acceptance criteria

- ${AC_FALLBACK}`),
    "placeholder: the fixture body really carries the drafter's fallback bullet",
  );
  assert(
    piSpecFromDraft({ type: "feature", body: placeholderBody, title: "the feature" }) === undefined,
    "placeholder: a plan whose only AC bullet is the fallback maps to NO spec",
  );
  const placed = placePiSpecSection(placeholderBody, "feature", "the feature");
  assert(
    placed.spec === undefined && placed.omitted !== undefined && placed.body === placeholderBody,
    `placeholder: so the body files with NO block, NO disclosure line and a traced reason (got ${JSON.stringify(
      placed.omitted,
    )})`,
  );
  assert(
    !placed.body.includes(PI_SPEC_OMISSION_PREFIX),
    "placeholder: an expected exclusion is not a failure, so no disclosure line is appended",
  );
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-pi-spec`);
process.exit(specExit());

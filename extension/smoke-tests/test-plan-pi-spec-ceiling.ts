#!/usr/bin/env bun
/**
 * plan-pi-spec — the CEILING half of the #1883 contract: the rendered section stays
 * under `PI_SPEC_SECTION_MAX_CHARS` for ANY input, measured in UTF-16 `.length` (the
 * units the forge cap and the budget reservation count), and the readiness note is
 * itself bounded. The one term that is not one unit per unit is the JSON escape: a
 * quote or a backslash takes two characters. The mapper replaces control characters
 * and lone surrogates (which would take six) before any field is clipped, so the
 * worst case is a field of backslashes. A valid surrogate pair (an emoji) is written
 * raw and costs nothing extra; the assertions below pin each of these facts.
 *
 * Split from `test-plan-pi-spec.ts` by the AGENTS.md 12 file-size cap; the mapper,
 * render, placement and re-filing assertions stay there. Both share
 * `lib/plan-pi-spec-fixture.ts` and each exits on its own counter.
 */
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_HEADING,
  PI_SPEC_MAX_CRITERIA,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_PROBLEM_MAX_CHARS,
  PI_SPEC_SECTION_MAX_CHARS,
  piSpecFromDraft,
  placePiSpecSection,
  renderPiSpecSection,
} from "../src/plan-pi-spec.ts";
import {
  assert,
  draftBody,
  draftBodyWithDescriptor,
  mustSpec,
  specExit,
} from "./lib/plan-pi-spec-fixture.ts";

// ------------------------------------------- the ceiling holds for ANY input

{
  // Astral text (emoji) is two UTF-16 units per character: a code-point clip would
  // have doubled the section past the ceiling the budget reserves for it.
  const astral = mustSpec(
    piSpecFromDraft({
      type: "feature",
      title: "t",
      // The problem field's source is the descriptor (#2171), so the astral run
      // that stresses the clip is passed there.
      body: draftBodyWithDescriptor(
        Array.from(
          { length: 14 },
          () => `${"🚀".repeat(300)} \`bun run ${"𝕌nicode".repeat(100)}-verify.sh\``,
        ),
        "🧪".repeat(PI_SPEC_PROBLEM_MAX_CHARS + 300),
      ),
    }),
    "ceiling: astral",
  );
  assert(
    astral.problem.length <= PI_SPEC_PROBLEM_MAX_CHARS &&
      astral.problem.endsWith("\u2026") &&
      astral.criteria.every((c) => c.text.length <= PI_SPEC_CRITERION_MAX_CHARS),
    `ceiling: every field is clipped in UTF-16 units, not code points — the astral problem stays at the bound with its marker (got ${astral.problem.length})`,
  );
  const astralProblem = "🧪".repeat(PI_SPEC_PROBLEM_MAX_CHARS + 300);
  // A naive `.slice` at an odd offset leaves a LONE low surrogate — the exact
  // corruption the clip must prevent, and the one `String.slice` never prevents.
  // "a" + the emoji string is what puts the cut between a pair's two units.
  const straddled = `${"a"}${astralProblem}`.slice(0, PI_SPEC_PROBLEM_MAX_CHARS);
  assert(
    straddled.charCodeAt(PI_SPEC_PROBLEM_MAX_CHARS - 1) >= 0xd800 &&
      straddled.charCodeAt(PI_SPEC_PROBLEM_MAX_CHARS - 1) <= 0xdbff,
    "ceiling: the fixture does straddle a surrogate pair (a naive slice would orphan one)",
  );
  assert(
    astral.problem.length <= PI_SPEC_PROBLEM_MAX_CHARS &&
      !/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(astral.problem) &&
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(astral.problem),
    "ceiling: a clip never splits a surrogate pair in the problem field",
  );
  const astralSection = renderPiSpecSection(astral);
  assert(
    astralSection.length <= PI_SPEC_SECTION_MAX_CHARS,
    `ceiling: an astral section stays under the ceiling (${astralSection.length} <= ${PI_SPEC_SECTION_MAX_CHARS})`,
  );
  const astralFiled = placePiSpecSection(draftBody(["a"]), "feature", "t").body;
  assert(
    astralFiled.length <= draftBody(["a"]).length + PI_SPEC_SECTION_MAX_CHARS + 2,
    "ceiling: a placed body stays within its reservation",
  );
}

// ------------------------------------- the JSON escape the ceiling is derived from

{
  // Pinned on what the MAPPER hands the render, since that is the only input the
  // ceiling promises for: a control character or a lone surrogate is replaced
  // before the clip, so it can never reach JSON as a six-character escape. A quote
  // or a backslash does take two, which is the factor the ceiling pays for.
  const problemOf = (text: string): string =>
    renderPiSpecSection(
      mustSpec(
        piSpecFromDraft({
          type: "feature",
          title: "t",
          // #2171: the problem's source is the draft's descriptor line, so the text
          // under test goes there — the title is only the fallback, and rendering
          // it would silently exercise that path instead of the one under test.
          body: draftBodyWithDescriptor(["a"], text),
        }),
        "escape: problem",
      ),
    );
  assert(
    problemOf("a\u0001b").includes('"a b"') && !problemOf("a\u0001b").includes("\\u0001"),
    "escape: a control character is a space in the field, never a six-character escape",
  );
  assert(
    problemOf("a\ud83db").includes('"a�b"') && !problemOf("a\ud83db").includes("\\ud83d"),
    "escape: a lone surrogate is U+FFFD in the field, never a six-character escape",
  );
  assert(
    problemOf("a🚀b").includes('"a🚀b"'),
    "escape: a valid surrogate pair is written raw, so an astral character costs no escape",
  );
  assert(
    problemOf('a"b\\c').includes('"a\\"b\\\\c"'),
    "escape: a quote and a backslash take two characters each, the factor the ceiling pays for",
  );
}

// ------------------------------------------------- the worst case sits under it

{
  // Every unit of every clipped field is a backslash: the one unit JSON writes as
  // two characters, so the most a field can cost. Fourteen bullets, so the cap
  // applies and `size L` is in the note.
  const bs = "\\";
  // Exactly AT the bound, never over it: a criterion longer than
  // `PI_SPEC_CRITERION_MAX_CHARS` is no longer clipped into the block, it makes
  // the whole block refuse to file, so the render this measures must be the widest
  // one that actually files.
  const worst = mustSpec(
    piSpecFromDraft({
      type: "feature",
      title: "t",
      // The widest clipped field the ceiling pays for is the problem, and the
      // problem's source is the descriptor (#2171) — so an all-backslash run well
      // past the bound goes there, not in the title, which the mapper no longer
      // reads when the draft states a statement.
      body: draftBodyWithDescriptor(
        Array.from({ length: 14 }, () => bs.repeat(PI_SPEC_CRITERION_MAX_CHARS)),
        bs.repeat(PI_SPEC_PROBLEM_MAX_CHARS),
      ),
    }),
    "ceiling: worst",
  );
  // `plan --original` adds the request's id and hash, both at their widest.
  const section = renderPiSpecSection({
    ...worst,
    original: { id: "x".repeat(64), sha256: "0".repeat(64) },
  });
  assert(
    section.length <= PI_SPEC_SECTION_MAX_CHARS,
    `ceiling: the worst case renders under the ceiling (${section.length} <= ${PI_SPEC_SECTION_MAX_CHARS})`,
  );
  assert(
    section.length >= PI_SPEC_SECTION_MAX_CHARS - 400,
    `ceiling: the worst case comes close to the ceiling, so it is not inflated (${section.length} vs ${PI_SPEC_SECTION_MAX_CHARS})`,
  );
  const placed = placePiSpecSection(
    draftBody(Array.from({ length: 14 }, () => bs.repeat(PI_SPEC_CRITERION_MAX_CHARS))),
    "feature",
    bs.repeat(PI_SPEC_PROBLEM_MAX_CHARS),
  );
  assert(
    placed.omitted === undefined,
    `ceiling: the worst case files, and its block reads back (omitted=${placed.omitted})`,
  );
}

// ------------------------------ the plan ceiling at exactly MAX_CRITERIA

{
  // The widest input that can still file: every JSON-escaped unit is a
  // backslash, with the problem at its own bound as well as every criterion.
  const bs = "\\";
  const exact = mustSpec(
    piSpecFromDraft({
      type: "feature",
      title: "t",
      body: draftBodyWithDescriptor(
        Array.from({ length: PI_SPEC_MAX_CRITERIA }, () => bs.repeat(PI_SPEC_CRITERION_MAX_CHARS)),
        bs.repeat(PI_SPEC_PROBLEM_MAX_CHARS),
      ),
    }),
    "ceiling: exactly MAX_CRITERIA",
  );
  assert(
    exact.criteria.length === PI_SPEC_MAX_CRITERIA &&
      exact.criteria.every(
        (c) =>
          c.text.length === PI_SPEC_CRITERION_MAX_CHARS &&
          c.text === bs.repeat(PI_SPEC_CRITERION_MAX_CHARS),
      ) &&
      exact.problem === bs.repeat(PI_SPEC_PROBLEM_MAX_CHARS),
    "ceiling: the exact-cap fixture really carries MAX_CRITERIA maximum-width fields",
  );
  const section = renderPiSpecSection(exact);
  assert(
    section.length <= PI_SPEC_SECTION_MAX_CHARS,
    `ceiling: MAX_CRITERIA maximum-width criteria render within the section ceiling (${section.length} <= ${PI_SPEC_SECTION_MAX_CHARS})`,
  );
}

// ---------------------------------------------- an omitted filing stays bounded

{
  // A block the placer itself refuses carries the disclosure line, and that line
  // is what the reservation pays for — so bound both together.
  const oversized = placePiSpecSection(
    [
      draftBody(["a"]),
      PI_SPEC_HEADING,
      "",
      "```pi-spec v1",
      `{"problem":"${"x".repeat(9000)}","criteria":[],"size":"L"}`,
      "```",
      "",
    ].join("\n"),
    "feature",
    "t",
  );
  assert(
    oversized.omitted === undefined ||
      oversized.body.length <=
        draftBody(["a"]).length + PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS,
    `ceiling: an omitted filing stays inside the reservation (omitted=${oversized.omitted})`,
  );
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-pi-spec-ceiling`);
process.exit(specExit());

#!/usr/bin/env bun
/**
 * `plan --template`: the prose slots follow the contract (plan-template.ts).
 *
 *   done_when      → the `## Acceptance criteria` bullets are `spec.criteria`, one
 *                    each, the same text, also when the draft had more than the
 *                    block holds
 *   summary        → `## Summary` holds `spec.problem`; the drafted
 *                    `## Context & motivation` it replaces is not filed beside it;
 *                    the problem is plain text, its markup escaped
 *                    and the criteria are neutralised as the summary is: no hidden
 *                    comment, no fold opened or closed, `<` and `&` as entities in a
 *                    code span too,
 *                    and the reservation still covers the escaped text
 *   size           → `spec.size` in words (S small, M medium, L large)
 *   balance        → a prose section that leaves a fence open is refused with a reason
 *                    naming it, and the driver halts on it (draft-invalid, nothing
 *                    filed); an HTML comment, fold or block in prose is escaped and placed
 *                    (test-plan-template-escape.ts holds the escaping)
 *   once           → a heading drafted twice is written once; an empty section is
 *                    left out
 *
 * The default layout is untouched: `test-plan-layout-default.ts` holds its bytes.
 */

import { parsePiSpec } from "../src/lean/spec.ts";
import { DEFAULT_PLAN_LAYOUT } from "../src/plan-body-layout.ts";
import { criteriaOf, sectionOf, sections } from "../src/plan-body-readers.ts";
import * as finalBody from "../src/plan-driver-final-body.ts";
import { PI_SPEC_CRITERION_MAX_CHARS, PI_SPEC_MAX_CRITERIA } from "../src/plan-pi-spec.ts";
import { plainLine } from "../src/plan-template-plain.ts";
import {
  type PlanTemplate,
  parsePlanTemplate,
  templateLayout,
  templateReservation,
} from "../src/plan-template.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { draftBodyWithDescriptor } from "./lib/plan-pi-spec-fixture.ts";

const { assert, state } = makeAssert();

function checked(text: string): PlanTemplate {
  const t = parsePlanTemplate(text);
  if ("error" in t) throw new Error(`the test template is refused: ${t.error}`);
  return t;
}

const TEMPLATE = checked(
  [
    "<details>",
    "<summary>Contract</summary>",
    "",
    "{{contract}}",
    "",
    "</details>",
    "",
    "{{summary}}",
    "",
    "{{size}}",
    "",
    "{{done_when}}",
    "",
    "{{where}}",
    "",
    "{{rest}}",
    "",
  ].join("\n"),
);
const parts = (drafted: string, type: "feature" | "epic" = "feature") => ({
  drafted,
  disclosures: [],
  images: "",
  contract: { type, title: "Plan body: prose from the contract" },
  provenance: undefined,
});
/** The laid-out body, or the reason it was refused. */
function laidOut(drafted: string, template = TEMPLATE): string | { refused: string } {
  try {
    return templateLayout(template)(parts(drafted));
  } catch (err) {
    return { refused: (err as Error).message };
  }
}
const body = (laid: string | { refused: string }): string =>
  typeof laid === "string" ? laid : `REFUSED: ${laid.refused}`;

// done_when is the contract's criteria, one bullet each, the same text — also when the
// draft carried more criteria than the block embeds.
{
  const many = Array.from({ length: PI_SPEC_MAX_CRITERIA + 2 }, (_, i) => `criterion ${i + 1}`);
  const laid = body(laidOut(draftBodyWithDescriptor(many, "lay the prose out")));
  const back = parsePiSpec(laid);
  const texts = back.ok ? back.spec.criteria.map((c) => c.text) : ["(no block)"];
  assert(
    JSON.stringify(criteriaOf(laid)) === JSON.stringify(texts),
    `done_when: the bullets are spec.criteria (${criteriaOf(laid).length} bullets, ${texts.length} criteria)`,
  );
  assert(
    sectionOf(laid, "## Acceptance criteria")
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .every((l, i) => l === `- ${texts[i]}`),
    "done_when: one `- ` bullet a criterion, its text verbatim",
  );
  assert(
    sectionOf(laid, "## Acceptance criteria").includes(
      "_2 more drafted criteria are not in the contract and not listed here._",
    ),
    "done_when: the criteria the block cannot hold are counted, not listed as done-when",
  );
  assert(
    laid.indexOf("pi-spec readiness:") > 0 &&
      laid.indexOf("```pi-spec v1") < laid.indexOf("## Summary") &&
      laid.indexOf("pi-spec readiness:") < laid.indexOf("## Summary"),
    "contract: a size-L block with its readiness line stays in the contract slot, above the prose",
  );
  assert(
    laid.includes("Size: large"),
    `size: L in words (${JSON.stringify(sectionOf(laid, "## Summary"))})`,
  );
}

// summary from spec.problem, in place of the drafted context section; size in words.
{
  const laid = body(laidOut(draftBodyWithDescriptor(["one", "two"], "lay the prose out")));
  const back = parsePiSpec(laid);
  assert(
    back.ok && sectionOf(laid, "## Summary").startsWith(`## Summary\n\n${back.spec.problem}\n\n`),
    `summary: spec.problem under ## Summary (${JSON.stringify(sectionOf(laid, "## Summary"))})`,
  );
  assert(
    sectionOf(laid, "## Context & motivation") === "",
    "summary: the drafted context section is not written beside it",
  );
  assert(
    laid.includes("\nSize: small\n") && laid.indexOf("Size: small") < laid.indexOf("## Accept"),
    "size: S in words, in the size slot",
  );
  const medium = body(laidOut(draftBodyWithDescriptor(["1", "2", "3", "4"], "d")));
  assert(medium.includes("\nSize: medium\n"), "size: M in words");
}

// Without a contract (an epic) the slots keep the drafted sections and size is left out.
{
  const drafted = draftBodyWithDescriptor(["one"], "an epic");
  const laid = templateLayout(TEMPLATE)(parts(drafted, "epic"));
  assert(
    sectionOf(laid, "## Context & motivation") !== "" && !laid.includes("Size:"),
    "no contract: the drafted sections stay, no size line",
  );
}

// Every prose section is checked for balanced fences before it is placed; HTML in it is escaped.
{
  const base = draftBodyWithDescriptor(["one", "two"], "balance");
  const open = laidOut(`${base}\n\n## Technical context\n\n\`\`\`ts\nconst a = 1;\n`);
  assert(
    typeof open !== "string" && open.refused.includes("{{rest}}") && /fence/.test(open.refused),
    `balance: an open fence is refused, naming the slot (${typeof open === "string" ? "laid out" : open.refused})`,
  );
  const cases: [string, string][] = [
    ["an open comment", "## References\n\n- a <!-- never closed"],
    ["an open fold", "## Technical context\n\n<details>\nopen fold"],
    ["a stray fold close", "## Technical context\n\nshut </details> here"],
    ["an open <pre>", "## References\n\n<pre>\nopen pre"],
    ["an open <script>", "## Technical context\n\n   <SCRIPT type=x>\nopen"],
    ["an open <style>", "## Technical context\n\n<style>\nopen"],
    ["an open <textarea>", "## Technical context\n\n<textarea\nopen"],
    ["an open <?", "## Technical context\n\n<?php echo 1;"],
    ["an open <![CDATA[", "## Technical context\n\n<![CDATA[ x"],
    ["an open <!X declaration", "## Technical context\n\n<!DOCTYPE\nhtml"],
    ["a <pre> closed only by a later section", "## Notes\n\n<pre>\nx\n\n## More\n\n</pre>"],
  ];
  for (const [name, section] of cases) {
    const laid = laidOut(`${base}\n\n${section}\n`);
    const under = section.split("\n\n").slice(1).join("\n\n");
    assert(
      typeof laid === "string" && laid.includes(under.trim().replaceAll("<", "&lt;")),
      `balance: ${name} is escaped and placed (${typeof laid === "string" ? "placed" : laid.refused})`,
    );
  }
  const folded = laidOut(
    `${base}\n\n## Technical context\n\n<details>\n\n\`<details>\`\n\n</details>\n`,
  );
  assert(typeof folded === "string", "balance: a closed fold in prose is placed");
  const closed = laidOut(`${base}\n\n## Technical context\n\n\`\`\`ts\nconst a = 1;\n\`\`\`\n`);
  assert(typeof closed === "string", "balance: a closed fence in prose is placed");
  for (const html of [
    "<pre>\nx\n</PRE>",
    "<script>x</script>",
    "<?php echo 1; ?>",
    "<!DOCTYPE html>",
    "<![CDATA[ x\n]]>",
    "<prefix> is no pre tag",
    "code below\n\n    <pre> indented",
  ]) {
    const placed = laidOut(`${base}\n\n## Technical context\n\n${html}\n`);
    assert(
      typeof placed === "string",
      `balance: ${JSON.stringify(html)} is placed (${typeof placed === "string" ? "placed" : placed.refused})`,
    );
  }

  const assemble = finalBody.assembleFinalBody as (args: unknown) => unknown;
  const result = assemble({
    body: `${base}\n\n## Technical context\n\n\`\`\`\nopen\n`,
    residual: [],
    openPoints: [],
    baseFallback: undefined,
    images: [],
    provenance: undefined,
    duplicate: { risk: undefined, sourceIssue: undefined },
    piSpec: { type: "feature", title: "Balance" },
    template: TEMPLATE,
  });
  assert(
    typeof result === "object" && result !== null && "refused" in result,
    `balance: the final body comes back refused, not written (${typeof result})`,
  );
  const halt = (finalBody as Record<string, unknown>).proseRefusedHalt;
  const halted =
    typeof halt === "function"
      ? halt("the {{rest}} section leaves a fence open", "feature", "Balance", [], [])
      : undefined;
  assert(
    halted?.filingFailure?.reason === "draft-invalid" &&
      halted.issueUrl === undefined &&
      String(halted.filingFailure.detail).includes("{{rest}}"),
    "balance: the driver halts on it, draft-invalid, nothing filed, the reason named",
  );
  const why = "the filled body holds 2 live pi-spec v1 blocks";
  const other = typeof halt === "function" ? halt(why, "feature", "Balance", [], []) : undefined;
  assert(
    typeof other?.spec === "string" &&
      other.spec.includes(why) &&
      !other.spec.includes("close every fence"),
    `balance: the halt's text fits every refusal and names it (${String(other?.spec)})`,
  );
}

// No section twice; an empty section is left out.
{
  const drafted = [
    draftBodyWithDescriptor(["one", "two"], "once"),
    "## References\n\n- references/second.md",
    "## Edge cases & pitfalls\n\n- none",
    "## Empty heading",
  ].join("\n\n");
  const laid = body(laidOut(drafted));
  const headings = sections(laid).map((s) => s.split("\n")[0]);
  assert(
    headings.filter((h) => h === "## References").length === 1 &&
      sectionOf(laid, "## References").includes("references/plan.md") &&
      sectionOf(laid, "## References").includes("references/second.md"),
    `once: a heading drafted twice is written once, both parts kept (${headings.join(" | ")})`,
  );
  assert(
    headings.filter((h) => h === "## Edge cases & pitfalls").length === 1,
    "once: an identical repeat is written once",
  );
  assert(!laid.includes("## Empty heading"), "once: an empty section is left out");
  const spaced = body(laidOut(`${drafted}\n\n## References   \n\n- references/third.md`));
  assert(
    sections(spaced).filter((s) => s.split("\n")[0]?.trim() === "## References").length === 1 &&
      sectionOf(spaced, "## References").includes("references/third.md"),
    "once: a repeat with trailing spaces on its heading joins the first",
  );
  const notes = body(laidOut(`${drafted}\n\n## Notes\n\n- alpha beta\n\n## Notes\n\n- alpha`));
  assert(
    /^- alpha$/m.test(notes) && notes.includes("- alpha beta"),
    "once: a repeat that is only part of the first copy is still kept",
  );
  assert(new Set(headings).size === headings.length, "once: every heading appears once");
}

// The contract's problem is neutralised in the summary: it cannot close a fold or open
// a section; without a contract a drafted `## Summary` is kept beside the context.
{
  const folded = checked(
    [
      "<details>\n<summary>Contract</summary>\n\n{{contract}}\n\n</details>",
      "<details>\n<summary>Summary</summary>\n\n{{summary}}\n\n</details>",
      "{{done_when}}\n\n{{rest}}\n",
    ].join("\n\n"),
  );
  for (const problem of ["</details>", "## Acceptance criteria", "<!-- x", "> quoted", "1. one"]) {
    const laid = body(laidOut(draftBodyWithDescriptor(["one", "two"], problem), folded));
    assert(
      parsePiSpec(laid).ok &&
        sectionOf(laid, "## Summary").split("\n")[2] !== problem &&
        JSON.stringify(criteriaOf(laid)) === JSON.stringify(["one", "two"]) &&
        sections(laid).filter((s) => s.startsWith("## Acceptance criteria")).length === 1,
      `summary: a problem ${JSON.stringify(problem)} is plain text (${JSON.stringify(sectionOf(laid, "## Summary"))})`,
    );
  }
  const drafted = `## Summary\n\nDRAFTED SUMMARY TEXT\n\n${draftBodyWithDescriptor(["one"], "ctx")}`;
  const filed = body(laidOut(drafted));
  const problem = parsePiSpec(filed);
  assert(
    problem.ok &&
      sectionOf(filed, "## Summary").startsWith(`## Summary\n\n${problem.spec.problem}\n\nSize:`) &&
      !filed.includes("DRAFTED SUMMARY TEXT"),
    `summary: with a contract a drafted ## Summary is dropped, the problem alone (${JSON.stringify(sectionOf(filed, "## Summary"))})`,
  );
  const untitled = draftBodyWithDescriptor(["one", "two"], "x").replace(
    /^## Context[\s\S]*?(?=## Accept)/,
    "",
  );
  const fallback = body(laidOut(untitled));
  assert(
    sectionOf(fallback, "## Summary").startsWith(
      "## Summary\n\nPlan body: prose from the contract\n\nSize:",
    ),
    `summary: without a drafted context the summary is the title the problem falls back to (${JSON.stringify(sectionOf(fallback, "## Summary"))})`,
  );
  const epic = templateLayout(TEMPLATE)(parts(drafted, "epic"));
  assert(
    epic.includes("DRAFTED SUMMARY TEXT") && epic.includes("Descriptor: ctx"),
    "no contract: a drafted ## Summary and the context section are both kept",
  );
}

// A repeated `## Acceptance criteria`: its bullets are not in the contract, so they are counted.
{
  const drafted = `${draftBodyWithDescriptor(["one", "two"], "rep")}\n\n## Acceptance criteria\n\n- three distinct\n- four distinct`;
  const laid = body(laidOut(drafted));
  assert(
    sections(laid).filter((s) => s.startsWith("## Acceptance criteria")).length === 1 &&
      sectionOf(laid, "## Acceptance criteria").includes(
        "_2 more drafted criteria are not in the contract and not listed here._",
      ),
    `done_when: a repeat's criteria are counted, not lost (${JSON.stringify(sectionOf(laid, "## Acceptance criteria"))})`,
  );
}

// The criteria are neutralised as the summary is: a comment in one is shown, not hidden,
// a `<details>` in one neither opens a fold nor refuses the plan, a line-start marker opens
// nothing, and a code span's `<` and `&` are entities too (shown so). The block keeps the
// raw text.
{
  const criteria = [
    "secret <!-- hidden --> tail",
    "uses <details> tag",
    "closes </details> too",
    "writes &lt; literally",
    "# not a heading",
    "parses `Vec<u8>` and `a & b`",
  ];
  const laid = body(laidOut(draftBodyWithDescriptor(criteria, "neutralise the criteria")));
  const back = parsePiSpec(laid);
  assert(
    back.ok && JSON.stringify(back.spec.criteria.map((c) => c.text)) === JSON.stringify(criteria),
    `criteria: the block keeps the raw text (${laid.slice(0, 200)})`,
  );
  const bullets = sectionOf(laid, "## Acceptance criteria")
    .split("\n")
    .filter((l) => l.startsWith("- "));
  const want = [
    "- secret &lt;!-- hidden --> tail",
    "- uses &lt;details> tag",
    "- closes &lt;/details> too",
    "- writes &amp;lt; literally",
    "- \\# not a heading",
    "- parses `Vec&lt;u8>` and `a &amp; b`",
  ];
  for (const [i, line] of want.entries())
    assert(
      bullets[i] === line,
      `criteria: ${JSON.stringify(line)} (got ${JSON.stringify(bullets[i])})`,
    );
  const hidden = "a\u202Ab\u202Ec\u2066d\u2069e\u200Bf\u200Dg\u2060h\uFEFFi";
  assert(
    plainLine(hidden) === "abcdefghi",
    `criteria: bidi and zero-width characters are stripped (${JSON.stringify(plainLine(hidden))})`,
  );
  const lone = laidOut(draftBodyWithDescriptor(["one", "uses <details> tag"], "lone fold"));
  assert(
    typeof lone === "string",
    `criteria: a lone <details> in a criterion is placed, not refused (${typeof lone === "string" ? "placed" : lone.refused})`,
  );
  // At the bound: every criterion as long as the block allows, every unit escaped.
  const wide = Array.from(
    { length: PI_SPEC_MAX_CRITERIA },
    (_, i) => `${i}${"&".repeat(PI_SPEC_CRITERION_MAX_CHARS - String(i).length)}`,
  );
  const p = parts(draftBodyWithDescriptor(wide, "wide"));
  const full = body(laidOut(p.drafted));
  const extra = templateReservation(TEMPLATE);
  const plain = DEFAULT_PLAN_LAYOUT(p).length;
  assert(
    parsePiSpec(full).ok && full.length <= plain + extra,
    `criteria: the escaped criteria fit the reservation (${full.length} <= ${plain} + ${extra})`,
  );
}

process.exit(state.exit);

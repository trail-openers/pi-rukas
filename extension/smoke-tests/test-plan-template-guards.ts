#!/usr/bin/env bun
/**
 * `plan --template`: the guards around a caller's layout (plan-template.ts).
 *
 *   driver disclosures        → the compaction note and the NEVER CLAIM block go to
 *   (`> ` paragraphs)           {{rest}}, not into the slot of the section above them
 *   the provenance marker     → the LAST line of a laid-out body, so the wrapper's
 *                               inner holds every slot and its note is empty
 *   a compacted filing        → the compact description keeps both notes, as a
 *                               default body's does
 *   an upstream omission      → the omission line stands in the contract slot
 *   the allow-list            → a line that is not a slot, a fold line, a blank or
 *                               plain text (no `<`, no block opener) is refused, as
 *                               are a lone CR, control and format characters
 *                               and a run of 3+ backticks or tildes anywhere on a
 *                               line (a footnote's fence, a run in a sentence)
 *   <details>, comments       → fold markup only as whole lines from the strict
 *                               set; `<!` (a comment) anywhere, mixed case, other
 *                               attributes and the forms that slipped past a
 *                               comment scanner are refused; a fold whose slots
 *                               are all empty is left out whole
 *   driver-note lines         → a template line a compaction would carry as a
 *                               driver note is refused
 *   the size                  → the fitter reserves the template's own text
 *   the session record        → a template that is not text reads as corrupt
 */

import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PLAN_SESSION_VERSION, readSession } from "../src/headless/plan-session.ts";
import { parsePiSpec } from "../src/lean/spec.ts";
import { DEFAULT_PLAN_LAYOUT } from "../src/plan-body-layout.ts";
import { planFiledBodies } from "../src/plan-body-budget.ts";
import { provenanceWrapper, sectionOf } from "../src/plan-body-readers.ts";
import { codeAppendReservation } from "../src/plan-driver-phase3.ts";
import { compactedDisclosure, neverClaimDisclosureSection } from "../src/plan-dropped-artifact.ts";
import { PI_SPEC_OMISSION_PREFIX } from "../src/plan-pi-spec.ts";
import type { PlanProvenance } from "../src/plan-provenance.ts";
import { type PlanTemplate, parsePlanTemplate, templateLayout } from "../src/plan-template.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { draftBodyWithDescriptor } from "./lib/plan-pi-spec-fixture.ts";

const { assert, state } = makeAssert();

function checked(text: string): PlanTemplate {
  const t = parsePlanTemplate(text);
  if ("error" in t) throw new Error(`the test template is refused: ${t.error}`);
  return t;
}

const PROVENANCE: PlanProvenance = {
  line: "Planned by the template guard test",
  marker: { "plan-session": "template-guards" },
};
const CRITERIA = ["the planner fills the template", "a dry run never files"];
const DRAFTED =
  draftBodyWithDescriptor(CRITERIA, "fill a caller's layout") +
  compactedDisclosure({ maxItemsPerSection: 3, itemClipChars: 200 }) +
  neverClaimDisclosureSection(["phrase 1: an acceptance criterion was dropped"]);
const ORDERED = [
  "{{contract}}",
  "{{summary}}",
  "{{out_of_scope}}",
  "{{done_when}}",
  "{{open_questions}}",
  "{{rest}}",
].join("\n\n");
const parts = (title = "Plan body: a caller's layout") => ({
  drafted: DRAFTED,
  disclosures: [],
  images: "",
  contract: { type: "feature" as const, title },
  provenance: PROVENANCE,
});

// The driver's `> ` disclosures go to {{rest}}, and the marker stays the last line.
{
  const laid = templateLayout(checked(`${ORDERED}\n`))(parts());
  const wrap = provenanceWrapper(laid);
  assert(
    !sectionOf(laid, "## Out of scope").includes("> Compacted"),
    "disclosures: the compaction note is not filed in the out_of_scope slot",
  );
  assert(
    laid.indexOf("> Compacted") > laid.indexOf("## Open Questions") &&
      laid.indexOf("NEVER CLAIM filter disclosure") > laid.indexOf("## Open Questions"),
    "disclosures: both notes stand in {{rest}}, below the last named slot",
  );
  assert(
    wrap.note === "" && wrap.inner.includes("## Acceptance criteria"),
    `disclosures: the marker is the last line, every slot inside it (note ${JSON.stringify(wrap.note.slice(0, 60))})`,
  );
  assert(parsePiSpec(laid).ok, "disclosures: the block still reads back");
}

// A laid-out body compacted for filing keeps both notes in the compact description, as
// the default layout's does: the description is rebuilt in the default shape.
{
  const long = Array.from({ length: 12 }, (_, i) => `criterion ${i} ${"holds ".repeat(20)}`);
  const extra = `\n\n## Notes\n\n${Array.from({ length: 400 }, (_, i) => `- note ${i}`).join("\n")}`;
  const drafted =
    draftBodyWithDescriptor(long, "fill a caller's layout") +
    extra +
    compactedDisclosure({ maxItemsPerSection: 3, itemClipChars: 200 }) +
    neverClaimDisclosureSection(["phrase 1: an acceptance criterion was dropped"]);
  const laid = templateLayout(checked(`${ORDERED}\n`))({ ...parts(), drafted });
  const out = planFiledBodies(laid, "> the full text is in the first comment", 3000);
  const desc = out.body ?? "";
  assert(
    out.overflow !== undefined && parsePiSpec(desc).ok,
    "compacted: the description is compact and still a contract",
  );
  assert(
    desc.includes("> Compacted to fit"),
    "compacted: the description keeps the compaction note",
  );
  assert(
    desc.includes("NEVER CLAIM filter disclosure"),
    "compacted: the description keeps the NEVER CLAIM block",
  );
}

// A block omitted upstream: the omission line stands in the contract slot.
{
  const laid = templateLayout(checked(`${ORDERED}\n`))(parts(""));
  const line = laid.indexOf(PI_SPEC_OMISSION_PREFIX);
  assert(
    line >= 0 && line < laid.indexOf("## Context & motivation"),
    "omission: the line stands in the contract slot, above the prose",
  );
  assert(laid.split(PI_SPEC_OMISSION_PREFIX).length === 2, "omission: the line is written once");
}

// Static headings, unbalanced folds and every line off the allow-list are refused.
{
  const refusals: [string, string][] = [
    [
      "a static spec heading",
      '## Spec (pi-spec v1)\n\n```json\n{"fake":1}\n```\n\n{{contract}}\n\n{{rest}}\n',
    ],
    ["a static criteria heading", "{{contract}}\n\n## Acceptance criteria\n\n- fake\n\n{{rest}}\n"],
    ["an unclosed <details>", "<details>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a stray </details>", "{{contract}}\n\n</details>\n\n{{rest}}\n"],
    ["a <details> after a closed comment", "<!-- c --> <details>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a <details> split over two lines", "<details\nopen>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a trailing <details> after a comment", "{{contract}}\n\n{{rest}}\n\n<!-- x --><details>\n"],
    // The forms a comment scanner missed (third review): each hides or opens a live fold.
    ["an empty comment beside a fold", "<!--> <details> -->\n\n{{contract}}\n\n{{rest}}\n"],
    ["a dashed empty comment", "<!---> <details> -->\n\n{{contract}}\n\n{{rest}}\n"],
    ["a comment closed by --!>", "<!-- a --!> <details> -->\n\n{{contract}}\n\n{{rest}}\n"],
    ["a self-closing <details/>", "<details/>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a closed comment in prose", "{{contract}}\n\n<!-- a note -->\n\n{{rest}}\n"],
    ["a comment inside a fence", "{{contract}}\n\n```text\n<!-- x -->\n```\n\n{{rest}}\n"],
    ["a fold tag inside a fence", "{{contract}}\n\n```text\n<details>\n```\n\n{{rest}}\n"],
    ["a declaration", "<!DOCTYPE html>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a mixed-case fold", "<DETAILS>\n\n{{contract}}\n\n</DETAILS>\n\n{{rest}}\n"],
    ["an attribute off the list", "<details open>\n\n{{contract}}\n\n</details>\n\n{{rest}}\n"],
    ["a fold inside a line", "{{contract}}\n\nsee <details> here\n\n</details>\n\n{{rest}}\n"],
    ["a <summary> outside a fold", "<summary>x</summary>\n\n{{contract}}\n\n{{rest}}\n"],
    [
      "an indented close",
      "<details>\n\n    </details>\n\n{{contract}}\n\n</details>\n\n{{rest}}\n",
    ],
    ["a driver note line", "{{contract}}\n\n> Compacted to fit nothing\n\n{{rest}}\n"],
    ["a NEVER CLAIM line", "{{contract}}\n\n> **NEVER CLAIM filter disclosure**\n\n{{rest}}\n"],    // Not on the allow-list (fourth review and the rule that replaced the refusals).
    ["a <? line", "<?\n\n{{contract}}\n\n{{summary}}\n\n{{rest}}\n"],
    ["a <? line below the contract", "{{contract}}\n\nSee below.\n\n<?\n\n{{summary}}\n\n{{rest}}\n"],
    ["a <pre> line", "<pre>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a <script> line", "<script>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a <style> line", "<style>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a <textarea> line", "<textarea>\n\n{{contract}}\n\n{{rest}}\n"],
    ["a tag inside prose", "{{contract}}\n\nsee <b>this</b>\n\n{{rest}}\n"],
    ["a fence after a lone CR", "Intro\r~~~~\n\n{{contract}}\n\n{{summary}}\n\n{{rest}}\n"],
    ["a heading after a lone CR", "Intro\r## Fake\n\n{{contract}}\n\n{{rest}}\n"],
    ["a quote glued under {{rest}}", "{{contract}}\n\n{{rest}}\n> injected under the note\n"],
    ["a quote callout", "{{contract}}\n\n> Laid out by the caller\n\n{{summary}}\n\n{{rest}}\n"],
    ["a BOM", "\uFEFF{{contract}}\n\n{{rest}}\n"],
    ["a level-1 heading", "# Plan\n\n{{contract}}\n\n{{rest}}\n"],
    ["a level-3 heading", "{{contract}}\n\n   ### Notes\n\n{{rest}}\n"],
    ["a ~~~ fence", "{{contract}}\n\n~~~\nx\n~~~\n\n{{rest}}\n"],
    ["an indented code line", "{{contract}}\n\n    code\n\n{{rest}}\n"],
    ["a tab", "{{contract}}\n\na\tb\n\n{{rest}}\n"],
    ["a - list", "{{contract}}\n\n- item\n\n{{rest}}\n"],
    ["a * list", "{{contract}}\n\n * item\n\n{{rest}}\n"],
    ["a + list", "{{contract}}\n\n+ item\n\n{{rest}}\n"],
    ["a numbered list", "{{contract}}\n\n12. item\n\n{{rest}}\n"],
    ["a ) list", "{{contract}}\n\n1) item\n\n{{rest}}\n"],
    ["a setext = line", "{{contract}}\n\nTitle\n=====\n\n{{rest}}\n"],
    ["a table pipe", "{{contract}}\n\n| a | b |\n\n{{rest}}\n"],
    ["a NUL", "{{contract}}\n\na\u0000b\n\n{{rest}}\n"],
    ["a DEL", "{{contract}}\n\na\u007fb\n\n{{rest}}\n"],
    ["a zero-width space", "{{contract}}\n\na\u200bb\n\n{{rest}}\n"],
    ["a right-to-left override", "{{contract}}\n\na\u202eb\n\n{{rest}}\n"],
    ["a bidi isolate", "{{contract}}\n\na\u2066b\u2069\n\n{{rest}}\n"],
    ["a word joiner", "{{contract}}\n\na\u2060b\n\n{{rest}}\n"],
    ["a slot glued to the next", "{{contract}}\n{{rest}}\n"],
    ["text glued above a slot", "{{contract}}\n\ntext\n{{rest}}\n"],
    ["a slot glued to a fold", "<details>\n{{contract}}\n</details>\n\n{{rest}}\n"],
    ["a fold after a comment", "<!-- x --> <details>\n{{contract}}\n</details>\n{{rest}}\n"],
    // A fence run anywhere on a template line (R13): a footnote's own line opens a fence on
    // GitHub, and a `\` or `&` in its label is decoded there; a layout needs no fence.
    ["a footnote fence, t_fn_bs", "{{contract}}\n\nTRAILER[^1]\n\n[^1]: ```pi\\-spec v1\n\n{{rest}}\n"],
    ["a footnote fence, entity", "{{contract}}\n\n[^1]: ````pi&#x2d;original v1 id=x\n\n{{rest}}\n"],
    ["a footnote fence, tildes", "{{contract}}\n\n   [^1]: ~~~pi-spec v1\n\n{{rest}}\n"],
    ["a fence run in a sentence", "{{contract}}\n\nsee ```rust here\n\n{{rest}}\n"],
    ["a tilde run in a sentence", "{{contract}}\n\nsee ~~~ here\n\n{{rest}}\n"],
  ];
  for (const [name, text] of refusals) {
    const t = parsePlanTemplate(text);
    assert("error" in t, `refused: ${name} (${"error" in t ? t.error : "accepted"})`);
  }
  const twoTicks = parsePlanTemplate("{{contract}}\n\nuse ``x`` and ~~y~~ here\n\n{{rest}}\n");
  assert(
    !("error" in twoTicks),
    `accepted: a plain text line with two backticks or two tildes (${"error" in twoTicks ? twoTicks.error : "ok"})`,
  );
  const strict = parsePlanTemplate(
    '<details data-pi="spec" data-id="spec-1">\n<summary>Machine contract</summary>\n\n{{contract}}\n\n</details>\n\n<details>\n<summary>Notes</summary>\n\n{{rest}}\n\n</details>  \n',
  );
  assert(
    !("error" in strict),
    `accepted: folds on whole lines from the strict set (${"error" in strict ? strict.error : "ok"})`,
  );
  if (!("error" in strict)) {
    const laid = templateLayout(strict)(parts());
    assert(
      parsePiSpec(laid).ok && laid.indexOf('data-id="spec-1"') < laid.indexOf("```pi-spec v1"),
      "accepted: the contract folded with allowed attributes still reads back",
    );
  }
}

// A fold whose slots all come out empty is left out whole.
{
  const folded = checked(
    "<details>\n<summary>Machine contract</summary>\n\n{{contract}}\n\n{{original}}\n\n</details>\n\nLAID\n\n{{rest}}\n",
  );
  const laid = templateLayout(folded)({ ...parts(), contract: { type: "epic", title: "Layouts" } });
  assert(
    !laid.includes("<details>") && !laid.includes("</details>"),
    "fold: an empty fold is left out",
  );
  assert(laid.includes("LAID"), "fold: the text around it stays");
}

// The fitter reserves the template's own text: the laid-out body is no wider than the
// default body plus what the template adds to the reservation.
{
  const big = checked(`${"x".repeat(5000)}\n\n${ORDERED}\n\n${"y".repeat(5000)}\n`);
  const reservationDraft = {
    type: "feature" as const,
    body: DRAFTED,
    title: "Plan body: a caller's layout",
  };
  const extra =
    codeAppendReservation(PROVENANCE, "feature", reservationDraft, big) -
    codeAppendReservation(PROVENANCE, "feature", reservationDraft);
  const laid = templateLayout(big)(parts());
  const plain = DEFAULT_PLAN_LAYOUT(parts());
  assert(extra >= 10_000, `size: the template's text is reserved (${extra})`);
  assert(
    laid.length <= plain.length + extra,
    `size: the laid-out body fits the reservation (${laid.length} <= ${plain.length} + ${extra})`,
  );
}

// A session record whose template is not text reads as corrupt.
{
  const dir = await mkdtemp(path.join(os.tmpdir(), "plan-template-guards-"));
  const record = {
    v: PLAN_SESSION_VERSION,
    id: "s1",
    descriptor: "d",
    turn: 1,
    answers: [],
    template: 7,
  };
  await writeFile(path.join(dir, "s1.json"), JSON.stringify(record));
  assert((await readSession(dir, "s1")) === "corrupt", "session: a non-text template is corrupt");
}

process.exit(state.exit);

#!/usr/bin/env bun
/**
 * `plan --template`: notes, closers and hidden characters in the drafted prose
 * (plan-template.ts, plan-template-plain.ts), each read as GitHub reads it.
 *
 *   status   → a criteria section's status note is taken only from a line outside fenced
 *              code, so a fenced `_<details>` line is not re-emitted raw under the bullets
 *   driver   → a driver note (`> Compacted to fit`, the NEVER CLAIM block) is escaped as
 *              the prose is, so a `</details>` in it closes no fold
 *   closer   → a fence closes only on spaces and tabs after the run: a closer followed by
 *              NBSP, a form feed, a vertical tab or another space character leaves the
 *              fence open, and the prose is refused
 *   hidden   → format characters, U+2028, U+2029 and NUL are stripped from the drafted
 *              prose before it is read, and a backtick in an info string is seen past a
 *              U+2028 or U+2029
 *   plain    → NUL is stripped from the contract's plain text too
 *
 * Every placed body keeps exactly the template's folds, its later `## ` section outside
 * every fence and below the folds, and its trailer last, outside every fence.
 */

import { outsideFences, unterminatedFenceLine } from "../src/lean/spec.ts";
import { sectionOf } from "../src/plan-body-readers.ts";
import { escapeProse, plainLine, proseFences } from "../src/plan-template-plain.ts";
import { type PlanTemplate, parsePlanTemplate, templateLayout } from "../src/plan-template.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { draftBodyWithDescriptor } from "./lib/plan-pi-spec-fixture.ts";

const { assert, state } = makeAssert();

const FOLDS = [
  "<details>",
  "<summary>Contract</summary>",
  "</details>",
  "<details>",
  "<summary>Criteria</summary>",
  "</details>",
];
const checked = parsePlanTemplate(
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
    "<details>",
    "<summary>Criteria</summary>",
    "",
    "{{done_when}}",
    "",
    "</details>",
    "",
    "{{rest}}",
    "",
    "TRAILER TEMPLATE TEXT",
    "",
  ].join("\n"),
);
if ("error" in checked) throw new Error(`the test template is refused: ${checked.error}`);
const TEMPLATE: PlanTemplate = checked;
function laidOut(drafted: string): string | { refused: string } {
  try {
    return templateLayout(TEMPLATE)({
      drafted,
      disclosures: [],
      images: "",
      contract: { type: "feature" as const, title: "Plan body: notes and closers" },
      provenance: undefined,
    });
  } catch (err) {
    return { refused: (err as Error).message };
  }
}
const base = draftBodyWithDescriptor(["one", "two"], "notes");
const LATER = "\n\n## Later section\n\nlater words\n";
const body = (prose: string) => `${base}\n\n${prose}${LATER}`;
const shown = (laid: string | { refused: string }) =>
  typeof laid === "string" ? JSON.stringify(laid.slice(laid.indexOf("## Summary"))) : laid.refused;

/** No fence is left open and the lines outside fenced code that carry `<` are the template's folds. */
function foldsOnly(laid: string): boolean {
  const lines = laid.split("\n");
  const outside = outsideFences(lines);
  const markup = lines.filter((l, i) => outside[i] && l.includes("<"));
  return (
    unterminatedFenceLine(laid) === undefined && JSON.stringify(markup) === JSON.stringify(FOLDS)
  );
}

/**
 * The lines outside fenced code that carry `<` are exactly the template's folds, the later
 * section stands outside every fence below them, and the trailer is last.
 */
function sound(laid: string | { refused: string }): boolean {
  if (typeof laid !== "string" || !foldsOnly(laid)) return false;
  const lines = laid.split("\n");
  const outside = outsideFences(lines);
  const later = lines.indexOf("## Later section");
  const trailer = lines.indexOf("TRAILER TEMPLATE TEXT");
  return (
    later > lines.lastIndexOf("</details>") &&
    outside[later] === true &&
    trailer > later &&
    outside[trailer] === true &&
    sectionOf(laid, "## Later section").startsWith("## Later section\n\nlater words")
  );
}

// status: a line in a drafted fence is code, never a status note.
for (const [name, inner] of [
  ["open fold", "_<details>"],
  ["close fold", "_</details>"],
  ["comment", "_ <!-- x"],
] as const) {
  const laid = laidOut(body(`## Acceptance criteria\n\n\`\`\`\n${inner}\n\`\`\``));
  const criteria = typeof laid === "string" ? sectionOf(laid, "## Acceptance criteria") : "";
  assert(
    sound(laid) && !criteria.split("\n").some((l) => l.trim().startsWith("_")),
    `status: a fenced "${inner}" (${name}) is no status note and the folds stay the template's (${shown(laid)})`,
  );
}
// …and in a repeated criteria section, the last one, whose fence runs to the end of the
// drafted prose (the later section is in it, so only the folds are checked).
{
  const laid = laidOut(
    body(
      "## Acceptance criteria\n\n- three\n\n## Other\n\nx\n\n## Acceptance criteria\n\n```\n_<details>\n```\n```",
    ),
  );
  assert(
    typeof laid === "string" &&
      foldsOnly(laid) &&
      !/^_.*details/m.test(sectionOf(laid, "## Acceptance criteria")),
    `status: a repeat's fenced "_<details>" stays out (${shown(laid)})`,
  );
}
// An unfenced status note stays, escaped.
{
  const laid = laidOut(body("## Acceptance criteria\n\n_Status: <draft> for now_\n\n- one"));
  assert(
    sound(laid) &&
      typeof laid === "string" &&
      sectionOf(laid, "## Acceptance criteria").includes("_Status: &lt;draft> for now_"),
    `status: an unfenced note stays, its "<" as &lt; (${shown(laid)})`,
  );
}

// driver: a driver note is escaped as the prose is.
for (const note of [
  "> Compacted to fit </details>",
  "> Compacted to fit <details>",
  "> **NEVER CLAIM filter disclosure** x <!--",
]) {
  const laid = laidOut(body(`## Notes\n\n${note}\n\nafter`));
  assert(
    sound(laid) && typeof laid === "string" && laid.includes(note.replaceAll("<", "&lt;")),
    `driver: the note "${note}" is escaped and closes no fold (${shown(laid)})`,
  );
}

// closer: only spaces and tabs may follow a closing run.
for (const [name, tail] of [
  ["NBSP", "\u00A0"],
  ["form feed", "\f"],
  ["vertical tab", "\v"],
  ["ideographic space", "\u3000"],
  ["en quad", "\u2000"],
] as const) {
  const laid = laidOut(body(`## Notes\n\n\`\`\`\ncode\n\`\`\`${tail}\n\nmore words`));
  assert(
    typeof laid !== "string" && /fence on its line \d+ open/.test(laid.refused),
    `closer: a closer followed by ${name} leaves the fence open, so the prose is refused (${shown(laid)})`,
  );
}
{
  const laid = laidOut(body("## Notes\n\n```\ncode\n``` \t \n\nmore words"));
  assert(sound(laid), `closer: spaces and tabs after the run close the fence (${shown(laid)})`);
  // A BOM is a format character: stripped before the prose is read, so the closer closes.
  const bom = laidOut(body("## Notes\n\n```\ncode\n```\uFEFF\n\nmore words"));
  assert(
    sound(bom) && typeof bom === "string" && !bom.includes("\uFEFF"),
    `closer: a BOM after the run is stripped and the fence closes (${shown(bom)})`,
  );
}

// hidden: an info string's backtick is seen past U+2028 and U+2029.
for (const sep of ["\u2028", "\u2029"]) {
  const at = sep === "\u2028" ? "U+2028" : "U+2029";
  const lines = [`\`\`\`x${sep}\``, "<!--", "```"];
  const read = proseFences(lines);
  assert(
    read.fenced[1] === false && read.open === 3,
    `hidden: "\`\`\`x${at}\`" opens no fence, the later run does (${JSON.stringify(read)})`,
  );
  assert(
    escapeProse(lines.join("\n")).includes("&lt;!--"),
    `hidden: the "<!--" after "\`\`\`x${at}\`" is escaped`,
  );
  const item = proseFences([`- \`\`\`x${sep}\``, "text"]);
  assert(
    item.contained === undefined,
    `hidden: "- \`\`\`x${at}\`" is no fence run in a list item (${JSON.stringify(item)})`,
  );
}
{
  const laid = laidOut(body("## Notes\n\n```x\u2028`\n<!--\n```\n\nafter words"));
  assert(
    typeof laid !== "string" && /fence on its line \d+ open/.test(laid.refused),
    `hidden: after the U+2028 is stripped the info string's backtick opens no fence and the later run is open (${shown(laid)})`,
  );
}
// hidden: stripped from the drafted prose, fenced code included.
{
  const laid = laidOut(
    body("## Notes\n\na\u200Bb\u2060c\u2028d\u2029e\u0000f\u00ADg\n\n```\nx\u200By\u0000z\n```"),
  );
  const notes = typeof laid === "string" ? sectionOf(laid, "## Notes") : "";
  assert(
    sound(laid) &&
      typeof laid === "string" &&
      notes.includes("abcdefg") &&
      notes.includes("```\nxyz\n```") &&
      !/[\p{Cf}\u2028\u2029]/u.test(laid) &&
      !laid.includes("\u0000"),
    `hidden: format characters, U+2028, U+2029 and NUL are stripped from the prose (${shown(laid)})`,
  );
}

// plain: NUL is stripped from the contract's plain text.
{
  const got = plainLine("x\u0000y <b>");
  assert(got === "xy &lt;b>", `plain: NUL is stripped (${JSON.stringify(got)})`);
}

process.exit(state.exit);

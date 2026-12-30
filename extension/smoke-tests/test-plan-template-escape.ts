#!/usr/bin/env bun
/**
 * `plan --template`: drafted prose carries no HTML (plan-template-plain.ts `escapeProse`).
 *
 *   escape   → every `<` outside fenced code in a drafted section, code spans included,
 *              is `&lt;`, so no `<pre>`, `<div>` or other HTML block hides a fence and no
 *              inline tag runs over the sections after it; a fenced block keeps its `<`
 *              as written
 *   fences   → the fence check reads fences as GitHub does: a backtick fence whose info
 *              string holds a backtick is no fence, and an indented fence a list may end
 *              elsewhere, or a fence opened on a list item's or a quote's line, is refused
 *   probes   → the round-6 probes: a list fence closed at column 0 is refused, a code
 *              span over two lines leaves no raw tag, and a lone CR is a line break
 *   plain    → the contract's plain text loses every format character (`\p{Cf}`) and the
 *              line and paragraph separators
 *   hidden   → a drafted `pi-spec v1` or `pi-original v1` fence disguised by a hidden
 *              character in its info string (U+200B, U+00AD, NUL, U+2028) is read as
 *              GitHub reads it: the real contract and the real original stay, verbatim
 *   default  → the default layout keeps the prose as drafted
 *
 * Every later `## ` section must stay a section: no fence is open at its line and the
 * template's own trailer is outside any fence.
 */

import {
  fencedBlocks,
  outsideFences,
  parsePiSpec,
  unterminatedFenceLine,
} from "../src/lean/spec.ts";
import { DEFAULT_PLAN_LAYOUT } from "../src/plan-body-layout.ts";
import { sectionOf } from "../src/plan-body-readers.ts";
import { type PlanOriginal, keptOriginalInfo, planOriginal } from "../src/plan-original.ts";
import { plainLine } from "../src/plan-template-plain.ts";
import { type PlanTemplate, parsePlanTemplate, templateLayout } from "../src/plan-template.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { draftBodyWithDescriptor } from "./lib/plan-pi-spec-fixture.ts";

const { assert, state } = makeAssert();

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
    "{{rest}}",
    "",
    "TRAILER TEMPLATE TEXT",
    "",
  ].join("\n"),
);
if ("error" in checked) throw new Error(`the test template is refused: ${checked.error}`);
const TEMPLATE: PlanTemplate = checked;
const parts = (drafted: string) => ({
  drafted,
  disclosures: [],
  images: "",
  contract: { type: "feature" as const, title: "Plan body: prose from the contract" },
  provenance: undefined,
});
function laidOut(drafted: string): string | { refused: string } {
  try {
    return templateLayout(TEMPLATE)(parts(drafted));
  } catch (err) {
    return { refused: (err as Error).message };
  }
}
const shown = (laid: string | { refused: string }) =>
  typeof laid === "string" ? "placed" : laid.refused;
const base = draftBodyWithDescriptor(["one", "two"], "escape");
const LATER = "\n\n## Later section\n\nlater words\n";

/**
 * The later section is a section and the trailer is outside every fence. With no `<`
 * left outside code no HTML block can hide a fence, so the fence reading holds.
 */
function laterIsSection(laid: string): boolean {
  const lines = laid.split("\n");
  const outside = outsideFences(lines);
  const at = (text: string) => lines.indexOf(text);
  return (
    unterminatedFenceLine(laid) === undefined &&
    at("## Later section") > 0 &&
    outside[at("## Later section")] === true &&
    at("TRAILER TEMPLATE TEXT") > at("## Later section") &&
    outside[at("TRAILER TEMPLATE TEXT")] === true &&
    sectionOf(laid, "## Later section").startsWith("## Later section\n\nlater words")
  );
}

// The reviewer's probe: a fence line inside a <pre> block.
{
  const laid = laidOut(`${base}\n\n## Notes\n\n<pre>\n\`\`\`\n</pre>\n\`\`\`${LATER}`);
  assert(
    typeof laid === "string" && laid.includes("## Notes\n\n&lt;pre>\n```\n</pre>\n```\n"),
    `escape: <pre> before a fence is &lt;pre>, the fence keeps its lines (${shown(laid)})`,
  );
  assert(
    typeof laid === "string" && laterIsSection(laid),
    "escape: after <pre> and a fence the later section and the trailer stand outside any fence",
  );
}

// A type-6 block (<div>) that hid a <pre> opener.
{
  const laid = laidOut(
    `${base}\n\n## Notes\n\n<div>\n\`\`\`\n</div>\n\n<pre>\n\`\`\`\n\nafter${LATER}`,
  );
  assert(
    typeof laid === "string" && laid.includes("## Notes\n\n&lt;div>\n```\n</div>\n\n<pre>\n```"),
    `escape: <div> is &lt;div>, the fence after it holds the rest as code (${shown(laid)})`,
  );
  assert(
    typeof laid === "string" && laterIsSection(laid),
    "escape: after <div> and <pre> the later section and the trailer stand outside any fence",
  );
}

// An inline <pre> mid-line, and one on a lazy continuation line.
{
  const laid = laidOut(`${base}\n\n## Notes\n\nword <pre> mid\n\npara\n    <pre>\nmore${LATER}`);
  assert(
    typeof laid === "string" &&
      laid.includes("word &lt;pre> mid") &&
      laid.includes("para\n    &lt;pre>\nmore"),
    `escape: an inline and a lazy-continuation <pre> are &lt;pre> (${shown(laid)})`,
  );
  assert(typeof laid === "string" && !/<pre>/.test(laid), "escape: no raw <pre> is left");
  assert(typeof laid === "string" && laterIsSection(laid), "escape: inline <pre>: later section");
}

// A code span's `<` is `&lt;` too (shown so), and so is one after a backslash; a fenced
// block keeps its `<` as written.
{
  const laid = laidOut(
    `${base}\n\n## Notes\n\nuse \`<b>\` and \`\`a \` <i>\`\` here, \\<kbd>, \` lone <u>\n\n\`\`\`html\n<div>\n\`\`\`${LATER}`,
  );
  assert(
    typeof laid === "string" &&
      laid.includes("use `&lt;b>` and ``a ` &lt;i>`` here, \\&lt;kbd>, ` lone &lt;u>") &&
      laid.includes("```html\n<div>\n```"),
    `escape: a span's and an escaped "<" are &lt;, a fence stays as written (${typeof laid === "string" ? JSON.stringify(sectionOf(laid, "## Notes")) : laid.refused})`,
  );
  const table = laidOut(
    `${base}\n\n## Notes\n\n| a | b |\n| - | - |\n| \`x | <pre> \` | y |${LATER}`,
  );
  assert(
    typeof table === "string" && table.includes("| `x | &lt;pre> ` | y |"),
    `escape: a span holding "|" is escaped, as a table splits it (${shown(table)})`,
  );
}

// Fences read as GitHub reads them.
{
  const info = laidOut(`${base}\n\n## Notes\n\n\`\`\` a\`b\nx\n\`\`\`${LATER}`);
  assert(
    typeof info !== "string" && /fence on its line/.test(info.refused),
    `fences: a backtick fence's info string with a backtick opens nothing, so the next fence is open (${shown(info)})`,
  );
  const list = laidOut(`${base}\n\n## Notes\n\n- item\n  \`\`\`\n<pre>\n\`\`\`${LATER}`);
  assert(
    typeof list !== "string" && /indented fence/.test(list.refused),
    `fences: a list's fence that a line indented less may end is refused (${shown(list)})`,
  );
}

// The reviewer's three probes (round 6). An opener indented in a list item and closed at
// column 0: GitHub ends the item there and the column-0 line opens a fence that never closes.
for (const [name, notes] of [
  ["- item", "- item\n  ```\n  code\n```\n\n<pre>"],
  ["1. item", "1. item\n   ```\n   code\n```\n\nafter <details> words"],
] as const) {
  const laid = laidOut(`${base}\n\n## Notes\n\n${notes}${LATER}`);
  assert(
    typeof laid !== "string" && /indented fence/.test(laid.refused),
    `probe 1: a "${name}" fence closed at a column less indented is refused (${shown(laid)})`,
  );
}
// A fence run after a list marker or a quote prefix opens a fence in that container,
// which this reading does not follow: refused.
for (const notes of ["- ```\n  code\n  ```\n  <details>\n  ```", "> ```\n> <details>\n> ```"]) {
  const laid = laidOut(`${base}\n\n## Notes\n\n${notes}${LATER}`);
  assert(
    typeof laid !== "string" && /list item or a quote/.test(laid.refused),
    `probe 1: a fence opened on a list or quote line is refused (${JSON.stringify(notes)}: ${shown(laid)})`,
  );
}

// A code span across a line break: every "<" outside fenced code is escaped, spans too.
for (const tag of ["details", "pre"]) {
  const laid = laidOut(`${base}\n\n## Notes\n\nx \`a\nb\` <${tag}> \`c\n\nmore${LATER}`);
  assert(
    typeof laid === "string" &&
      laid.includes(`b\` &lt;${tag}> \`c`) &&
      !sectionOf(laid, "## Notes").includes(`<${tag}>`),
    `probe 2: <${tag}> after a span over two lines is &lt;${tag}> (${shown(laid)})`,
  );
  assert(
    typeof laid === "string" && laterIsSection(laid),
    `probe 2: after <${tag}> the later section and the trailer stand outside any fence`,
  );
}

// A lone CR is a line break on GitHub: it becomes LF before the prose is read.
{
  const laid = laidOut(`${base}\n\n## Notes\n\nintro\r\`\`\`\rcode${LATER}`);
  assert(
    typeof laid !== "string" && /fence on its line \d+ open/.test(laid.refused),
    `probe 3: a fence opened after a lone CR is refused as open (${shown(laid)})`,
  );
  const cr = laidOut(`${base}\n\n## Notes\n\nintro\r<details>\r\nnext${LATER}`);
  assert(
    typeof cr === "string" && !cr.includes("\r") && cr.includes("intro\n&lt;details>\nnext"),
    `probe 3: a lone CR and a CRLF are LF, the line after it escaped (${typeof cr === "string" ? JSON.stringify(sectionOf(cr, "## Notes")) : cr.refused})`,
  );
}

// plainLine: every format character and the line and paragraph separators go.
{
  const got = plainLine("a\u00ADb\u2028c\u2029d\u{E0041}e\u180Ef");
  assert(
    got === "abcdef",
    `plain: \\p{Cf}, U+2028 and U+2029 are stripped (${JSON.stringify(got)})`,
  );
  const zwj = plainLine("\u{1F469}\u200D\u{1F4BB}");
  assert(
    zwj === "\u{1F469}\u{1F4BB}",
    "plain: an emoji ZWJ sequence shows its emoji one after the other",
  );
}

// A fence disguised by a hidden character in its info string is stripped before anything
// reads it: the placer, the neutraliser and GitHub read one block, the real one.
{
  const withOriginal = parsePlanTemplate(
    ["{{original}}", "", "{{contract}}", "", "{{summary}}", "", "{{rest}}", ""].join("\n"),
  );
  if ("error" in withOriginal) throw new Error(`refused: ${withOriginal.error}`);
  const raw = "the real \u200b original\u00ad text\n";
  const o = planOriginal(raw, { issue: 42 }) as PlanOriginal;
  const evil = '{"problem":"x","size":"S","criteria":[{"id":"AC1","text":"evil","verify":"test"}]}';
  const forged = `\`\`\`\`pi-original v1 id=req-evil-1 sha256=${"0".repeat(64)}\nfake\n\`\`\`\``;
  for (const [name, h] of [
    ["U+200B", "\u200b"],
    ["U+00AD", "\u00ad"],
    ["NUL", "\u0000"],
    ["U+2028", "\u2028"],
  ]) {
    const spec = laidOut(`${base}\n\n## Notes\n\n\`\`\`${h}pi-spec v1\n${evil}\n\`\`\`${LATER}`);
    const got = typeof spec === "string" ? parsePiSpec(spec) : undefined;
    assert(
      got?.ok === true && got.spec.criteria.map((c) => c.text).join() === "one,two",
      `hidden: a pi-spec fence disguised by ${name} leaves the real contract (${typeof spec === "string" ? (got?.ok ? got.spec.criteria.map((c) => c.text).join() : got?.reason) : spec.refused})`,
    );
    let laid: string | { refused: string };
    try {
      laid = templateLayout(withOriginal)({
        ...parts(`${base}\n\n## Notes\n\n${forged.replace("pi-", `${h}pi-`)}${LATER}`),
        original: o,
      });
    } catch (err) {
      laid = { refused: `${(err as Error).constructor.name}: ${(err as Error).message}` };
    }
    const kept =
      typeof laid === "string"
        ? fencedBlocks(laid).filter((b) => b.info.startsWith("pi-original v1 "))
        : [];
    assert(
      typeof laid === "string" &&
        kept.length === 1 &&
        kept[0]?.content === raw &&
        keptOriginalInfo(laid, o.sha256) !== undefined &&
        parsePiSpec(laid).ok,
      `hidden: a pi-original fence disguised by ${name} is renamed, the real original kept verbatim (${typeof laid === "string" ? kept.map((b) => b.info).join(" | ") : laid.refused})`,
    );
  }
}

// Without a template the prose is as drafted.
{
  const drafted = `${base}\n\n## Notes\n\nword <pre> mid${LATER}`;
  assert(
    DEFAULT_PLAN_LAYOUT(parts(drafted)).includes("word <pre> mid"),
    "default: the prose is as drafted",
  );
}

process.exit(state.exit);

#!/usr/bin/env bun
/**
 * `plan --template`: the filed body holds the planner's blocks and no other
 * (plan-template-final.ts).
 *
 *   reorder  → a backtick fence whose info string holds a backtick (```` ```x` ````) is an
 *              opener to the contract reader and text to GitHub; a later drafted
 *              `pi-spec v1` block, moved up by a repeated heading, is never filed live,
 *              with or without an original, with a contract or without one (an epic)
 *   rename   → a drafted `pi-spec v1` or `pi-original v1` fence line, at depth 0, in a
 *              quote, in a list item, as a `~~~` fence or nested in another fence, is
 *              renamed to its `-example` form or the plan is refused; a disguised drafted
 *              `pi-original v1` is renamed without `--original` too
 *   encoded  → a drafted line that holds a run of 3+ backticks or tildes followed, anywhere
 *              later on it, by `\` or `&` refuses the plan, naming the line: a fence's
 *              info string, a footnote's fence, a code span in a sentence (refused by
 *              design); `rust`, `~~~ text`, `c++` and `json title="x"` fences are placed
 *   original → the original stays verbatim and hashed
 *   final    → the last check refuses a body whose live blocks are not the planner's:
 *              two contracts, readers that count otherwise, a missing contract, an
 *              original nobody asked for
 */

import { writeFileSync } from "node:fs";
import { fencedBlocks, opensOriginalFence, parsePiSpec } from "../src/lean/spec.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import {
  type PlanOriginal,
  originalReadBack,
  planOriginal,
  renderOriginalBlock,
} from "../src/plan-original.ts";
import { type PlanTemplate, parsePlanTemplate, templateLayout } from "../src/plan-template.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { draftBodyWithDescriptor } from "./lib/plan-pi-spec-fixture.ts";

const { assert, state } = makeAssert();

const checked = parsePlanTemplate(
  [
    "<details>",
    "<summary>Original</summary>",
    "",
    "{{original}}",
    "",
    "</details>",
    "",
    "<details>",
    "<summary>Contract</summary>",
    "",
    "{{contract}}",
    "",
    "</details>",
    "",
    "{{summary}}",
    "",
    "{{done_when}}",
    "",
    "{{rest}}",
    "",
    "TRAILER",
    "",
  ].join("\n"),
);
if ("error" in checked) throw new Error(`the test template is refused: ${checked.error}`);
const TEMPLATE: PlanTemplate = checked;

const J = '{"problem":"x","size":"S","criteria":[{"id":"AC1","text":"evil","verify":"test"}]}';
const OI = `pi-original v1 id=req-evil-1 sha256=${"0".repeat(64)}`;
const base = draftBodyWithDescriptor(["one", "two"], "final");
type Kind = "feature" | "epic";

function laidOut(
  drafted: string,
  type: Kind,
  original?: PlanOriginal,
): string | { refused: string } {
  try {
    return templateLayout(TEMPLATE)({
      drafted: `${base}\n\n${drafted}\n`,
      disclosures: [],
      images: "",
      contract: { type, title: "Plan body: the final check" },
      provenance: undefined,
      original,
    });
  } catch (err) {
    return { refused: (err as Error).message };
  }
}

/** A fence line at any depth (quotes, list markers, indent) with its info string. */
const ANY_FENCE = /^[\s>*+\-.)0-9]*(?:`{3,}|~{3,})\s*(.*)$/s;
/** An info string as GitHub reads it: backslash escapes and the entity forms these cases use. */
const asGithub = (info: string) =>
  info
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/&#[xX]([0-9a-fA-F]{1,6});/g, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
/** Fence lines, any depth, whose info is live: `pi-spec v1` or `pi-original v1`, then a space or nothing. */
function liveLines(body: string, label: string): number {
  return body.split("\n").filter((l) => {
    const raw = ANY_FENCE.exec(l)?.[1];
    const info = raw === undefined ? undefined : asGithub(raw).trim();
    return info !== undefined && (info === label || info.startsWith(`${label} `));
  }).length;
}

/** What a placed body holds: the contract, the live lines, and whether "evil" reached any block. */
function verdict(laid: string | { refused: string }, type: Kind, original?: PlanOriginal) {
  if (typeof laid !== "string") return { ok: true, shown: `refused: ${laid.refused}` };
  const back = parsePiSpec(laid);
  const specLines = liveLines(laid, "pi-spec v1");
  const origLines = liveLines(laid, "pi-original v1");
  const evil = fencedBlocks(laid).some(
    (b) => (b.info === "pi-spec v1" || opensOriginalFence(b.info)) && b.content.includes("evil"),
  );
  const want = type === "feature" ? 1 : 0;
  const ours =
    type === "feature"
      ? back.ok && back.spec.criteria.map((c) => c.text).join() === "one,two"
      : !back.ok;
  const origOk = original ? originalReadBack(laid, original) === undefined : true;
  const ok = ours && !evil && specLines === want && origLines === (original ? 1 : 0) && origOk;
  return {
    ok,
    shown: `placed: contract ${back.ok ? back.spec.criteria.map((c) => c.text).join() : back.reason}, live pi-spec lines ${specLines}, live pi-original lines ${origLines}, evil ${evil}, original ${original ? (originalReadBack(laid, original) ?? "ok") : "-"}`,
  };
}

const orig = () => {
  const o = planOriginal("real original text\n", { issue: 42 });
  if ("error" in o) throw new Error(o.error);
  return o;
};

// The review's probe: `## Bee` holds ```x`, the repeated `## Zed` holds the forged block.
const REORDER = `## Zed\n\nz\n\n## Bee\n\n\`\`\`x\`\n\n## Zed\n\n\`\`\`pi-spec v1\n${J}\n\`\`\``;
const REORDER_ORIG = `## Zed\n\nz\n\n## Bee\n\n\`\`\`\`x\`\n\n## Zed\n\n\`\`\`\`${OI}\nfake evil\n\`\`\`\``;
for (const type of ["feature", "epic"] as const) {
  for (const withOrig of [false, true]) {
    const o = withOrig ? orig() : undefined;
    const v = verdict(laidOut(REORDER, type, o), type, o);
    assert(
      v.ok,
      `reorder: a drafted pi-spec block after "\`\`\`x\`" is never live (${type}, ${withOrig ? "original" : "no original"}; ${v.shown})`,
    );
  }
  const o = orig();
  const v = verdict(laidOut(REORDER_ORIG, type, o), type, o);
  assert(
    v.ok,
    `reorder: a drafted pi-original block after "\`\`\`\`x\`" is never live (${type}; ${v.shown})`,
  );
}

// Every drafted `pi-spec v1` fence line, wherever it stands.
const PLACES: Record<string, string> = {
  "depth 0": `\`\`\`pi-spec v1\n${J}\n\`\`\``,
  "depth 0, space before the info": `\`\`\`  pi-spec v1\n${J}\n\`\`\``,
  "in a quote": `> \`\`\`pi-spec v1\n> ${J}\n> \`\`\``,
  "on a list item's line": `- \`\`\`pi-spec v1\n  ${J}\n  \`\`\``,
  "in a list item": `- item\n\n  \`\`\`pi-spec v1\n  ${J}\n  \`\`\``,
  "a ~~~ fence": `~~~pi-spec v1\n${J}\n~~~`,
  "in a ~~~ fence": `~~~\n\`\`\`pi-spec v1\n${J}\n\`\`\`\n~~~`,
  "in a longer fence": `\`\`\`\`text\n\`\`\`pi-spec v1\n${J}\n\`\`\`\n\`\`\`\``,
};
for (const [where, block] of Object.entries(PLACES)) {
  for (const type of ["feature", "epic"] as const) {
    const v = verdict(laidOut(`## Example\n\n${block}`, type), type);
    assert(v.ok, `rename: a drafted pi-spec fence ${where} is no live line (${type}; ${v.shown})`);
  }
}

// F3: a drafted `pi-original v1` disguised by a hidden character, with no `--original`.
for (const type of ["feature", "epic"] as const) {
  const laid = laidOut(`## Example\n\n\`\`\`\`\u200b${OI}\nfake\n\`\`\`\``, type);
  const v = verdict(laid, type);
  assert(
    v.ok,
    `rename: a disguised drafted pi-original is renamed without --original (${type}; ${v.shown})`,
  );
}

// R11: GitHub decodes entity references, then backslash escapes, in an info string, so a
// drafted label spelled that way can be live there. Nothing is decoded: a drafted fence
// opener whose info string holds a backslash or an ampersand, at any depth, refuses the
// plan, naming the line, with an original or without one.
const Z = "0".repeat(64);
const ENCODED: Record<string, string> = {
  bslash: `\`\`\`pi\\-spec v1\n${J}\n\`\`\``,
  entity: `\`\`\`pi&#45;spec v1\n${J}\n\`\`\``,
  entorig: `~~~pi&#x2d;original v1 id=req-42-1 sha256=${Z}\nfake evil\n~~~`,
  "entity space": `\`\`\`pi-spec&#32;v1\n${J}\n\`\`\``,
  "unknown entity": `\`\`\`pi&bogus;spec v1\n${J}\n\`\`\``,
  "pi\\&#45;spec v1": `\`\`\`pi\\&#45;spec v1\n${J}\n\`\`\``,
  "pi&#92;-spec v1": `\`\`\`pi&#92;-spec v1\n${J}\n\`\`\``,
  "pi&#x5c;-spec v1": `\`\`\`pi&#x5c;-spec v1\n${J}\n\`\`\``,
  "pi&#00000045;spec v1": `\`\`\`pi&#00000045;spec v1\n${J}\n\`\`\``,
  "pi&#x000002d;spec v1": `\`\`\`pi&#x000002d;spec v1\n${J}\n\`\`\``,
  "pi&#x0000002d;spec v1": `\`\`\`pi&#x0000002d;spec v1\n${J}\n\`\`\``,
  "pi\\&#45;original": `\`\`\`\`pi\\&#45;original v1 id=req-42-1 sha256=${Z}\nfake evil\n\`\`\`\``,
  "pi&#92;-original": `~~~pi&#92;-original v1 id=req-42-1 sha256=${Z}\nfake evil\n~~~`,
  "pi&#00000045;original": `\`\`\`\`pi&#00000045;original v1 id=req-42-1 sha256=${Z}\nfake evil\n\`\`\`\``,
  "pi&#x0000002d;original": `~~~pi&#x0000002d;original v1 id=req-42-1 sha256=${Z}\nfake evil\n~~~`,
  "nested, in a quote": `~~~~text\n> \`\`\`pi&#45;spec v1\n> ${J}\n> \`\`\`\n~~~~`,
};
for (const [name, block] of Object.entries(ENCODED)) {
  for (const withOrig of [false, true]) {
    const o = withOrig ? orig() : undefined;
    const laid = laidOut(`## Notes\n\n${block}`, "feature", o);
    const shown = typeof laid === "string" ? verdict(laid, "feature", o).shown : laid.refused;
    assert(
      typeof laid !== "string" && /line \d+/.test(laid.refused) && /backslash|ampersand/.test(laid.refused),
      `encoded: a drafted fence "${name}" refuses the plan, naming the line (${withOrig ? "original" : "no original"}; ${shown})`,
    );
  }
}

// R13: the `\`/`&` rule is position-free. A footnote definition's fence (`[^1]: ```pi\-spec
// v1`) is no line the renamer takes and its raw label is no `pi-spec`, yet GitHub decodes it
// to a live block; any drafted line with a run of 3+ backticks or tildes followed later on
// it by `\` or `&` refuses the plan, naming the line. A code span in a sentence written with
// such a run and an `&` is refused too: acceptable, by design.
const POSITION_FREE: Record<string, string> = {
  fn_bs: `see[^1]\n\n[^1]: \`\`\`pi\\-spec v1\n    ${J}\n`,
  fn_ent: `see[^1]\n\n[^1]: \`\`\`pi&#45;spec v1\n    ${J}\n`,
  fn_ent_orig: `see[^1]\n\n[^1]: \`\`\`\`pi&#x2d;original v1 id=req-evil-1 sha256=${Z}\n    fake\n`,
  fn_bs_orig: `see[^1]\n\n[^1]: ~~~pi\\-original v1 id=req-evil-1 sha256=${Z}\n    fake\n`,
  "code span sentence": "run ```make && make test``` now",
};
for (const [name, block] of Object.entries(POSITION_FREE)) {
  for (const withOrig of [false, true]) {
    const o = withOrig ? orig() : undefined;
    const laid = laidOut(`## Notes\n\n${block}`, "feature", o);
    const shown = typeof laid === "string" ? verdict(laid, "feature", o).shown : laid.refused;
    assert(
      typeof laid !== "string" && /line \d+/.test(laid.refused) && /backslash|ampersand/.test(laid.refused),
      `position-free: a drafted "${name}" refuses the plan, naming the line (${withOrig ? "original" : "no original"}; ${shown})`,
    );
  }
}

// Fences with no `\` or `&` in their info string: a plain drafted label is still renamed,
// an ordinary one placed as written, and the planner's blocks are the live ones.
const PLAIN: Record<string, { block: string; want: string }> = {
  "pi-spec v1": { block: `\`\`\`pi-spec v1\n${J}\n\`\`\``, want: "```pi-spec v1-example" },
  rust: { block: "```rust\nfn main() {}\n```", want: "```rust\nfn main() {}\n```" },
  "~~~ text": { block: "~~~ text\nplain & simple\n~~~", want: "~~~ text\nplain & simple\n~~~" },
  "c++": { block: "```c++\nint x;\n```", want: "```c++\nint x;\n```" },
  'json title="x"': {
    block: '```json title="x"\n{"a": 1}\n```',
    want: '```json title="x"\n{"a": 1}\n```',
  },
};
for (const [name, { block, want }] of Object.entries(PLAIN)) {
  for (const withOrig of [false, true]) {
    const o = withOrig ? orig() : undefined;
    const laid = laidOut(`## Notes\n\n${block}`, "feature", o);
    const v = verdict(laid, "feature", o);
    assert(
      typeof laid === "string" && laid.includes(want) && v.ok,
      `plain: a drafted fence "${name}" is placed${name === "pi-spec v1" ? ", renamed" : ""}, the planner's blocks the only live ones (${withOrig ? "original" : "no original"}; ${v.shown})`,
    );
    if (typeof laid === "string" && process.env.PLAN_FINAL_OUT)
      writeFileSync(`${process.env.PLAN_FINAL_OUT}/${name.replace(/[^a-z0-9]+/g, "-")}-${withOrig ? "o" : "n"}.md`, laid);
  }
}

// R12: GitHub opens a fence on a GFM footnote definition's own line (`[^1]: ```pi-spec v1`,
// its content indented, no closer needed), which the renamer does not take. A fence run
// followed by `pi-spec` or `pi-original` anywhere on a drafted line, not renamed, refuses
// the plan, naming the line: footnotes with backticks, tildes, a pi-original label and
// inside a list item, and a sentence that mentions such a run (refused too, by design).
const FOOTNOTE: Record<string, string> = {
  "footnote, backticks": `see[^1]\n\n[^1]: \`\`\`pi-spec v1\n    ${J}\n`,
  "footnote, closed": `see[^1]\n\n[^1]: \`\`\`pi-spec v1\n    ${J}\n    \`\`\``,
  "footnote, tildes": `see[^a]\n\n[^a]: ~~~pi-spec v1\n    ${J}\n`,
  "footnote, pi-original": `see[^1]\n\n[^1]: \`\`\`\`${OI}\n    fake evil\n`,
  "footnote in a list item": `- see[^1]\n\n  [^1]: \`\`\`pi-spec v1\n      ${J}\n`,
  "in a sentence": "write ```pi-spec v1 blocks by hand",
  "in a sentence, tildes": "or ~~~ pi-original v1 ones",
};
for (const [name, block] of Object.entries(FOOTNOTE)) {
  for (const withOrig of [false, true]) {
    const o = withOrig ? orig() : undefined;
    const laid = laidOut(`## Notes\n\n${block}`, "feature", o);
    const shown = typeof laid === "string" ? verdict(laid, "feature", o).shown : laid.refused;
    assert(
      typeof laid !== "string" && /line \d+/.test(laid.refused) && /not renamed/.test(laid.refused),
      `label: a drafted "${name}" refuses the plan, naming the line (${withOrig ? "original" : "no original"}; ${shown})`,
    );
  }
}
// A renamed or already `-example` label on a drafted line is no hit.
for (const block of [
  `\`\`\`pi-spec v1-example\n${J}\n\`\`\``,
  `~~~~pi-original v1-example id=x\nfake\n~~~~`,
  `\`\`\`pi-spec\nx\n\`\`\``,
]) {
  const laid = laidOut(`## Notes\n\n${block}`, "feature");
  const v = verdict(laid, "feature");
  assert(
    typeof laid === "string" && v.ok,
    `label: a drafted "${block.split("\n")[0]}" is placed, not refused (${v.shown})`,
  );
}

// The original is kept as handed: its pasted `pi-spec v1` fence and hidden characters too.
{
  const raw = `keep \u200b zw nul\u0000 end\r\ncrlf\n\`\`\`pi-spec v1\n${J}\n\`\`\`\n`;
  const o = planOriginal(raw, { issue: 7 });
  if ("error" in o) throw new Error(o.error);
  const laid = laidOut(`## Example\n\n\`\`\`pi-spec v1\n${J}\n\`\`\``, "feature", o);
  const placed = typeof laid === "string";
  assert(
    placed &&
      laid.includes(renderOriginalBlock(o)) &&
      originalReadBack(laid, o) === undefined &&
      o.text === raw.replace(/\r\n?/g, "\n"),
    `original: kept verbatim and hashed (${placed ? (originalReadBack(laid, o) ?? "ok") : laid.refused})`,
  );
}

// The last check itself.
const final = await import("../src/plan-template-final.ts").catch(() => undefined);
assert(final !== undefined, "final: the last check exists (plan-template-final.ts)");
if (final) {
  const spec: PiSpec = {
    problem: "p",
    size: "S",
    criteria: [{ id: "AC1", text: "one", verify: "test" } as PiSpec["criteria"][number]],
  };
  const block = `\`\`\`pi-spec v1\n${JSON.stringify(spec)}\n\`\`\``;
  const refuse = (why: string) => new Error(why);
  const run = (body: string, s: PiSpec | undefined, o?: PlanOriginal) => {
    try {
      return final.finalBodyInvariant(body, s, o, refuse) === body ? "kept" : "changed";
    } catch (err) {
      return `refused: ${(err as Error).message}`;
    }
  };
  assert(run(`${block}\n\ntext\n`, spec) === "kept", "final: the planner's one block is kept");
  const two = run(`${block}\n\n${block}\n`, spec);
  assert(two.startsWith("refused"), `final: two contracts are refused (${two})`);
  const split = run(`${block}\n\n\`\`\`x\`\n\`\`\`pi-spec v1\n${J}\n\`\`\`\n`, spec);
  assert(split.startsWith("refused"), `final: readers that count otherwise are refused (${split})`);
  const none = run("text\n", spec);
  assert(none.startsWith("refused"), `final: a missing contract is refused (${none})`);
  const extra = run(`${block}\n`, undefined);
  assert(
    extra.startsWith("refused"),
    `final: a contract the planner did not place is refused (${extra})`,
  );
  const other = run(block.replace('"one"', '"two"'), spec);
  assert(other.startsWith("refused"), `final: another contract is refused (${other})`);
  const footnote = run(`${block}\n\nsee[^1]\n\n[^1]: \`\`\`pi-spec v1\n    ${J}\n`, spec);
  assert(
    footnote.startsWith("refused"),
    `final: a pi-spec fence on a footnote's line is counted as GitHub reads it (${footnote})`,
  );
  const stray = run(`text\n\n\`\`\`\`${OI}\nfake\n\`\`\`\`\n`, undefined);
  assert(stray.startsWith("refused"), `final: an original nobody asked for is refused (${stray})`);
}

process.exit(state.exit);

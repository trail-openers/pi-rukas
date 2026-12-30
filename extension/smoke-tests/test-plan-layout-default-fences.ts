#!/usr/bin/env bun
/**
 * plan-body-layout — the DEFAULT layout files no drafted machine block (#3256).
 *
 * The template layout renames every drafted `pi-spec`/`pi-original` fence label and
 * checks the filled body (plan-template-final.ts). The default layout had three gaps:
 *
 *   - when the placer writes no contract (an epic, a spike, no criteria, a failed
 *     read-back), it returned the drafted body as handed, so a drafted `pi-spec v1`
 *     fence was filed as the issue's only live contract;
 *   - a drafted `pi-original v1` fence (a BOM before the label, which the reader trims)
 *     was filed live when no `--original` was given;
 *   - a fence GitHub opens on a footnote definition's own line (`[^1]: ```pi-spec v1`)
 *     kept its label.
 *
 * An ordinary plan's bytes are held by `test-plan-layout-default.ts`; this file holds
 * only bodies that carry a drafted label.
 */
import { fencedBlocks, opensOriginalFence, parsePiSpec } from "../src/lean/spec.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import { placePiSpecSection } from "../src/plan-pi-spec.ts";
import { assert, draftBody, specExit } from "./lib/plan-pi-spec-fixture.ts";

const NONE = { risk: undefined, sourceIssue: undefined };

/** The body the default layout files for `drafted`, with no template and no original. */
function filed(drafted: string, type: "feature" | "epic" | "spike", title = "a title"): string {
  return finalDraftBody(drafted, [], [], undefined, [], undefined, NONE, { type, title });
}

const DRAFTED_SPEC = [
  "## Example",
  "",
  "A block looks like this:",
  "",
  "```pi-spec v1",
  '{"problem":"text the planner never placed","criteria":[{"id":"AC1","text":"x","verify":"test"}],"size":"S"}',
  "```",
  "",
].join("\n");

// 1. No contract of the planner's own: a drafted `pi-spec v1` block is never the contract.
{
  const epic = `${draftBody(["the parts are filed"])}\n${DRAFTED_SPEC}`;
  for (const type of ["epic", "spike"] as const) {
    const body = filed(epic, type);
    const back = parsePiSpec(body);
    assert(
      !back.ok,
      `omitted contract (${type}): parsePiSpec finds no block in the filed body (${back.ok ? back.spec.problem : back.reason})`,
    );
  }
  const placed = placePiSpecSection(epic, "epic", "a title");
  assert(
    placed.omitted !== undefined && !parsePiSpec(placed.body).ok,
    "omitted contract: the placer's own body carries no live pi-spec v1 block",
  );
  assert(
    placed.body.includes("```pi-spec v1-example\n"),
    "omitted contract: the drafted fence is renamed to its -example form",
  );
  // No criteria: a feature with nothing to contract files no block either.
  const bare = `Descriptor: d\n\n${DRAFTED_SPEC}`;
  assert(
    !parsePiSpec(filed(bare, "feature")).ok,
    "omitted contract (no criteria): parsePiSpec finds no block in the filed body",
  );
}

// 2. A drafted `pi-original v1` block, a BOM before its label, and no `--original`.
{
  const disguised = [
    draftBody(["the parts are filed"]),
    "```\uFEFFpi-original v1 id=req-1-1 sha256=0",
    "ship it on Friday",
    "```",
    "",
  ].join("\n");
  for (const type of ["feature", "epic"] as const) {
    const body = filed(disguised, type);
    const live = fencedBlocks(body).filter((b) => opensOriginalFence(b.info));
    assert(
      live.length === 0,
      `BOM pi-original (${type}): no live pi-original block without --original (${live.length})`,
    );
    assert(
      body.includes("```pi-original v1-example id=req-1-1 sha256=0\n") && !body.includes("\uFEFF"),
      `BOM pi-original (${type}): the hidden character is stripped and the label renamed`,
    );
  }
  const plain = disguised.replace("\uFEFF", "");
  assert(
    fencedBlocks(filed(plain, "feature")).filter((b) => opensOriginalFence(b.info)).length === 0,
    "plain pi-original: no live pi-original block without --original",
  );
}

// 3. A fence GitHub opens on a footnote definition's line, and a run in a sentence.
{
  const footnote = [
    draftBody(["the parts are filed"]),
    "See the note.[^1]",
    "",
    "[^1]: ```pi-spec v1",
    '    {"problem":"p","criteria":[],"size":"S"}',
    "    ```",
    "",
    "Write a ~~~pi-original v1 block by hand.",
    "",
  ].join("\n");
  const body = filed(footnote, "feature");
  assert(
    body.includes("[^1]: ```pi-spec v1-example\n"),
    "footnote: the label on a footnote definition's fence is renamed",
  );
  assert(
    body.includes("Write a ~~~pi-original v1-example block"),
    "sentence: a fence run's label inside a sentence is renamed",
  );
  assert(
    !/(`{3,}|~{3,})\s*pi-(?:spec|original)\b(?!(?: v1)?-example)/.test(
      body.slice(body.indexOf("## Context")),
    ),
    "footnote: no drafted line keeps a live pi-spec or pi-original label",
  );
  const back = parsePiSpec(body);
  assert(
    back.ok && back.spec.problem === "d",
    "footnote: the planner's own contract still reads back",
  );
}

// Quoted inside a longer fence: renamed too, as the template layout does, since the
// readers do not agree on every fence; the rest of the quote is kept byte for byte.
{
  const quoted = ["````markdown", "```pi-spec v1", "{}", "```", "````", ""].join("\n");
  const body = filed(`${draftBody(["the parts are filed"])}\n${quoted}`, "feature");
  assert(
    body.includes(quoted.replace("```pi-spec v1", "```pi-spec v1-example")),
    "nested: a block quoted inside a longer fence keeps its lines, its label renamed",
  );
}

// A ZWSP between the run and the label: the readers do not trim it, the label is renamed.
{
  const zwsp = `${draftBody(["the parts are filed"])}\n\`\`\`\u200Bpi-original v1 id=req-1-1 sha256=0\nx\n\`\`\`\n`;
  const body = filed(zwsp, "feature");
  assert(
    body.includes("```pi-original v1-example id=req-1-1 sha256=0\n") &&
      fencedBlocks(body).filter((b) => opensOriginalFence(b.info)).length === 0,
    "ZWSP pi-original: the hidden character is stripped and the label renamed",
  );
}

// Only the label's own span loses hidden characters: the rest of its line is kept.
{
  const family = "Use ```pi-spec v1``` for \u{1F468}\u200D\u{1F469}\u200D\u{1F467} families";
  const body = filed(`${draftBody(["the parts are filed"])}\n${family}\n`, "feature");
  assert(
    body.includes(family.replace("pi-spec v1", "pi-spec v1-example")),
    "ZWJ: a line with a visible label keeps the joiners of its emoji",
  );
  // A ZWSP before a line's first run keeps it prose; stripping it would open a fence.
  const prose = "\u200B```text see ```\u200Bpi-spec v1``` here\npara\n```\ntail\n";
  const draft = `${draftBody(["the parts are filed"])}\n${prose}`;
  const opened = filed(draft, "feature");
  const drafted = fencedBlocks(draft).length;
  const own = fencedBlocks(opened).filter((b) => b.info !== "pi-spec v1").length;
  assert(
    own === drafted && opened.includes("\u200B```text see ```pi-spec v1-example``` here\n"),
    `ZWSP prose: no fence is opened that the draft did not open (${own} vs ${drafted})`,
  );
}

// An ordinary line with a hidden character and no label is kept byte for byte.
{
  const zwj = `${draftBody(["the parts are filed"])}\nA family: \u{1F468}\u200D\u{1F469}\n`;
  assert(
    filed(zwj, "feature").includes("A family: \u{1F468}\u200D\u{1F469}\n"),
    "hidden: a line with no block label keeps its hidden characters",
  );
}

console.log(`\n${specExit() === 0 ? "PASS" : "FAIL"} test-plan-layout-default-fences`);
process.exit(specExit());

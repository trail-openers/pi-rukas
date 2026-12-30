#!/usr/bin/env bun
/**
 * The filed-body readers respect fence nesting.
 *
 * A body that quotes an earlier plan verbatim inside a longer fence carries that
 * plan's `## ` headings, its `pi-spec v1` fence and its provenance marker as
 * CONTENT. A reader that takes the first textual match finds the quoted block or
 * marker instead of the body's own. Each reader here must agree with
 * `fencedBlocks`: what stands inside a fenced block is text, never structure, and
 * the provenance marker is the last one outside every fence.
 */

import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  blockCriteriaTexts,
  provenanceWrapper,
  sectionOf,
  sections,
  specBlockOf,
} from "../src/plan-body-readers.ts";
import { fileIssue } from "../src/plan-filing.ts";
import { bodyContainsForbiddenPhrase } from "../src/plan-validate.ts";

let exit = 0;
function assert(cond: boolean, msg: string, evidence?: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${evidence ? ` — got: ${evidence}` : ""}`);
    exit = 1;
  }
}

const OLD_MARKER = "<!-- pi-rukas:provenance v1 run=old -->";
const NEW_MARKER = "<!-- pi-rukas:provenance v1 run=new -->";

/** The earlier plan, as it was filed: its own sections, block and wrapper. */
const quotedPlan = [
  "_Planned for someone else_",
  "",
  "## Acceptance criteria",
  "",
  "- quoted criterion",
  "",
  "## Spec (pi-spec v1)",
  "",
  "```pi-spec v1",
  '{"criteria":[{"id":"AC1","text":"quoted criterion"}]}',
  "```",
  "",
  OLD_MARKER,
].join("\n");

/** A re-plan that quotes the earlier plan inside a longer fence, above its own block. */
const body = [
  "_Planned for the operator_",
  "",
  "## Context & motivation",
  "",
  "The earlier plan, verbatim:",
  "",
  "````text",
  quotedPlan,
  "````",
  "",
  "## Acceptance criteria",
  "",
  "- real criterion",
  "",
  "## Spec (pi-spec v1)",
  "",
  "```pi-spec v1",
  '{"criteria":[{"id":"AC1","text":"real criterion"}]}',
  "```",
  "pi-spec readiness: ready",
  "",
  NEW_MARKER,
].join("\n");

{
  const heads = sections(body).map((s) => s.split("\n")[0]);
  assert(
    JSON.stringify(heads) ===
      JSON.stringify(["## Context & motivation", "## Acceptance criteria", "## Spec (pi-spec v1)"]),
    "sections: a heading inside the quoting fence is content, not a section",
    JSON.stringify(heads),
  );
  // A CRLF body walks its fences as `fencedBlocks` does: the quoted heading stays content.
  const crlfHeads = sections(body.replace(/\n/g, "\r\n")).map((s) => s.split("\n")[0]);
  assert(
    JSON.stringify(crlfHeads) ===
      JSON.stringify([
        "## Context & motivation\r",
        "## Acceptance criteria\r",
        "## Spec (pi-spec v1)\r",
      ]),
    "sections: a CRLF body sees the same fences as an LF body",
    JSON.stringify(crlfHeads),
  );
  const ctx = sectionOf(body, "## Context & motivation");
  assert(
    ctx.includes(OLD_MARKER) && ctx.trimEnd().endsWith("````"),
    "sectionOf: the context section keeps the whole quoted plan",
    ctx,
  );
}

{
  const block = specBlockOf(body, (b) => b);
  assert(
    block.includes("real criterion") && !block.includes("quoted criterion"),
    "specBlockOf: the body's own block, not the quoted one",
    block,
  );
  assert(
    block.endsWith("pi-spec readiness: ready"),
    "specBlockOf: the readiness line travels with the block",
    block,
  );
}

{
  const texts = blockCriteriaTexts(body);
  assert(
    JSON.stringify(texts) === JSON.stringify(["real criterion"]),
    "blockCriteriaTexts: the pi-spec fence inside another fence is not the block",
    JSON.stringify(texts),
  );
}

{
  const w = provenanceWrapper(body);
  assert(w.last === NEW_MARKER, "provenanceWrapper: the last marker outside any fence", w.last);
  assert(
    w.first === "_Planned for the operator_" && w.inner.includes(OLD_MARKER) && w.note === "",
    "provenanceWrapper: the quoted marker stays in the drafted text",
    JSON.stringify(w),
  );
}

{
  // A fence-free body reads as it always did.
  const plain = ["_line_", "", "## A", "x", "", "## B", "y", "", NEW_MARKER, "note"].join("\n");
  assert(sections(plain).length === 2, "sections: an unfenced body is unchanged");
  const w = provenanceWrapper(plain);
  assert(
    w.first === "_line_" && w.last === NEW_MARKER && w.note === "note",
    "provenanceWrapper: an unfenced body is unchanged",
    JSON.stringify(w),
  );
}

{
  const PHRASE = "internal run identifier zx9q";
  // The inventory quotes operator context that carries a `## ` line of its own;
  // the phrase after it is still inventory, so it is not a hit.
  const inventoryQuote = [
    "## Prior context inventory",
    "",
    "````",
    "## Notes",
    `never claim ${PHRASE}`,
    "````",
    "",
    "## Problem",
    "clean",
  ].join("\n");
  assert(
    bodyContainsForbiddenPhrase(inventoryQuote, [PHRASE]).length === 0,
    "NEVER CLAIM scan: a heading quoted in the inventory does not end its exemption",
  );
  // A generated section that quotes an inventory heading is not the inventory.
  const fakeInventory = [
    "## Problem",
    "",
    "````",
    "## Prior context inventory",
    "````",
    `we ship ${PHRASE}`,
  ].join("\n");
  assert(
    JSON.stringify(bodyContainsForbiddenPhrase(fakeInventory, [PHRASE])) ===
      JSON.stringify([PHRASE]),
    "NEVER CLAIM scan: a quoted inventory heading exempts nothing",
  );
  // A fence-free body reads as it always did: a section with a line that starts
  // with the inventory's name is exempt, as before fences were walked.
  const plainInventoryLine = [
    "## Problem",
    "Prior context inventory notes below",
    `we ship ${PHRASE}`,
  ].join("\n");
  assert(
    bodyContainsForbiddenPhrase(plainInventoryLine, [PHRASE]).length === 0,
    "NEVER CLAIM scan: an unfenced body is unchanged",
  );
}

{
  // The filing's own marker readers: a body too large for the description budget is
  // compacted, and the disclosure the drafter wrote after ITS marker is put back below
  // the compact description's marker. A quoted earlier plan inside a fence carries a
  // marker of its own; taking that one would read the whole rest of the body as the
  // "disclosure" and paste it below the marker a second time.
  const DISCLOSURE = "> **NEVER CLAIM** the quoted plan's figures.";
  const big = [
    "_Planned for the operator_",
    "",
    "## Context & motivation",
    "",
    "The earlier plan, verbatim:",
    "",
    "````text",
    quotedPlan,
    "````",
    "",
    "x".repeat(5000),
    "",
    "## Acceptance criteria",
    "",
    "- real criterion",
    "",
    "## Spec (pi-spec v1)",
    "",
    "```pi-spec v1",
    '{"criteria":[{"id":"AC1","text":"real criterion"}]}',
    "```",
    "pi-spec readiness: ready",
    "",
    NEW_MARKER,
    "",
    DISCLOSURE,
  ].join("\n");
  const sent: string[] = [];
  const forge = {
    issueCreate: (_t: string, b: string) => {
      sent.push(b);
      return Promise.resolve({ url: "https://x/issues/9", number: 9 });
    },
    issueComment: () => Promise.resolve(),
  } as never;
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-rukas-fences-"));
  const res = await fileIssue(root, "t", big, () => Promise.resolve(forge));
  const filed = sent[0] ?? "";
  const count = (s: string) => filed.split(s).length - 1;
  assert(
    res.url !== undefined &&
      count(NEW_MARKER) === 1 &&
      count("## Acceptance criteria") === 1 &&
      count(DISCLOSURE) === 1 &&
      filed.trimEnd().endsWith(`${NEW_MARKER}\n\n${DISCLOSURE}`),
    "fileIssue: a compacted body keeps its own marker's disclosure once, below that marker",
    filed,
  );
}

process.exit(exit);

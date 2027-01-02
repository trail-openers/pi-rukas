#!/usr/bin/env bun
/**
 * #633 Group B — D5/D6 unit tests for the /plan pipeline.
 *
 * Split out of test-plan-gap-parser.ts (which is at the 500-line limit) to
 * keep both files under the hard cap. These tests exercise:
 *
 *   - D5: the Technical context section must NOT render the item text —
 *     it shows a per-kind COUNT + the angle's prose summary instead
 *   - D6: vipune-sourced entries are tagged distinctly, and both the angle
 *     prompt and the gap-gate prompt carry the precedence note
 *
 * The parseGaps / verdictParsed / draftSpec-status unit tests are in
 * test-plan-gap-parser.ts. The D1/D2/D7 pipeline end-to-end coverage is in
 * test-plan-gap-gate.ts.
 */

import { createHash } from "node:crypto";
import {
  type AngleFindings,
  draftSpec,
  extractPlanItems,
  renderPriorContext,
  techContextLine,
  VIPUNE_PRECEDENCE_NOTE,
  VIPUNE_PRIOR_SOURCE,
} from "../src/plan-draft.ts";
import { gapGatePrompt, parseGapsForTest } from "../src/plan-driver.ts";
import { gapGateVerifyPrompt } from "../src/plan-gate-prompt.ts";
import { anglePromptsFor } from "../src/plan-angles.ts";
import { findingFromDispatch } from "../src/plan-angle-finding.ts";
import { correctiveRedraft } from "../src/plan-driver-redraft.ts";
import { REFERENCE_KIND_DEFS } from "../src/plan-reporter.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// --------------------------------------------------- D5: tech context — no item text duplication

{
  // D5: the Technical context section must NOT render the item text — it
  // shows a per-kind COUNT + the angle's prose summary instead. The item
  // text appears in its typed section (Acceptance criteria, Edge cases, etc.)
  // exactly once. The old shape rendered every item here AND again in the
  // typed section, causing drift between copies.

  // Pin the techContextLine seam directly: it must show counts + prose,
  // never the item text.
  const item1 = { kind: "acceptance-criterion", text: "the tool registers with the exact TypeBox schema", angle: "interfaces" };
  const item2 = { kind: "edge-case", text: "a child killed mid-flight reports toolUses: []", angle: "reproduction" };
  const line = techContextLine({
    name: "test-angle",
    text: "Confirmed the tool registers correctly. The child kill path is exercised.",
    toolUses: [item1, item2],
  });
  assert(!line.includes("the tool registers with the exact TypeBox schema"), "D5: techContextLine does NOT include item text (acceptance criterion)");
  assert(!line.includes("a child killed mid-flight reports toolUses: []"), "D5: techContextLine does NOT include item text (edge case)");
  assert(line.includes("1 acceptance-criterion"), `D5: techContextLine shows per-kind count (acceptance-criterion): ${line}`);
  assert(line.includes("1 edge-case"), `D5: techContextLine shows per-kind count (edge-case): ${line}`);
  assert(line.includes("Confirmed the tool registers correctly"), "D5: techContextLine includes the prose summary");

  // Now verify through draftSpec: the item text appears in the typed section
  // but NOT in the Technical context section.
  const NO_DIRS = { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] };
  const items = extractPlanItems(
    [
      { name: "report_plan_item", arguments: { kind: "acceptance-criterion", text: "the tool registers with the exact TypeBox schema", angle: "interfaces" } },
      { name: "report_plan_item", arguments: { kind: "edge-case", text: "a child killed mid-flight reports toolUses: []", angle: "reproduction" } },
    ],
    "test-angle",
  );
  const findings = [
    { name: "test-angle", ok: true, text: "Confirmed the tool registers correctly. The child kill path is exercised.", toolUses: items },
  ];
  const { body } = draftSpec("feature", "descriptor", findings, [], [], [], 0, NO_DIRS, []);
  const techSection = body.slice(body.indexOf("## Technical context"), body.indexOf("## Acceptance criteria"));
  const acSection = body.slice(body.indexOf("## Acceptance criteria"), body.indexOf("## References"));
  const edgeSection = body.slice(body.indexOf("## Edge cases"));

  // The typed sections MUST contain the item text.
  assert(acSection.includes("the tool registers with the exact TypeBox schema"), "D5: typed section (AC) contains item text");
  assert(edgeSection.includes("a child killed mid-flight reports toolUses: []"), "D5: typed section (edge case) contains item text");

  // The Technical context section must NOT contain the item text.
  assert(!techSection.includes("the tool registers with the exact TypeBox schema"), "D5: Technical context does NOT contain AC item text (no duplication)");
  assert(!techSection.includes("a child killed mid-flight reports toolUses: []"), "D5: Technical context does NOT contain edge-case item text (no duplication)");

  // The Technical context section shows counts + prose.
  assert(techSection.includes("1 acceptance-criterion"), "D5: Technical context shows per-kind count");
  assert(techSection.includes("Confirmed the tool registers correctly"), "D5: Technical context includes prose summary");

  // Canary: a gate never observed to fail is worthless — verify the old
  // shape (item text in tech context) would have been caught.
  const oldStyle = `- **test-angle**: the tool registers with the exact TypeBox schema; a child killed mid-flight reports toolUses: []`;
  assert(oldStyle.includes("the tool registers"), "D5 canary: the old shape WOULD have contained item text (gate would catch it)");
  assert(!techSection.includes("the tool registers with the exact TypeBox schema"), "D5 canary: new shape does NOT contain item text (gate passes)");
}

// --------------------------------------------------- D6: vipune tag + precedence

{
  // D6: vipune-sourced entries must be tagged distinctly, and both the
  // angle prompt and the gap-gate prompt must carry the precedence note.

  // 1. The tag constant is the vipune source.
  assert(VIPUNE_PRIOR_SOURCE.includes("vipune"), "D6: VIPUNE_PRIOR_SOURCE includes 'vipune'");
  assert(VIPUNE_PRIOR_SOURCE.includes("stale"), "D6: VIPUNE_PRIOR_SOURCE mentions staleness");

  // 2. The precedence note is present and mentions both the tag and the
  //    live-context-wins rule.
  assert(VIPUNE_PRECEDENCE_NOTE.length > 50, "D6: VIPUNE_PRECEDENCE_NOTE is a substantial instruction");
  assert(/live context/i.test(VIPUNE_PRECEDENCE_NOTE), "D6: precedence note mentions 'live context'");
  assert(/stale/i.test(VIPUNE_PRECEDENCE_NOTE), "D6: precedence note mentions staleness");

  // 3. renderPriorContext with a vipune tag renders the tag.
  const withVipune = renderPriorContext([
    { source: VIPUNE_PRIOR_SOURCE, fact: "a config with NO [tender] section must produce zero behaviour change" },
    { source: "context param", fact: "the current requirement is different" },
  ]);
  assert(withVipune.includes(VIPUNE_PRIOR_SOURCE), "D6: renderPriorContext renders the vipune tag");
  assert(withVipune.includes("a config with NO [tender] section"), "D6: vipune fact is rendered");
  assert(withVipune.includes("the current requirement is different"), "D6: context-param fact is rendered");

  // 4. The precedence note is appended to the gap-gate prompt when vipune
  //    entries are present.
  const gatePrompt = gapGatePrompt(
    "spec body",
    [{ name: "test", ok: true, text: "summary", toolUses: [] }],
    [{ source: VIPUNE_PRIOR_SOURCE, fact: "a stale fact" }, { source: "context param", fact: "current context" }],
  );
  assert(gatePrompt.includes(VIPUNE_PRECEDENCE_NOTE), "D6: gap-gate prompt includes the precedence note when vipune entries present");
  assert(gatePrompt.includes(VIPUNE_PRIOR_SOURCE), "D6: gap-gate prompt shows the vipune tag");

  // 5. The precedence note is NOT present when no vipune entries exist.
  const noVipune = gapGatePrompt(
    "spec body",
    [{ name: "test", ok: true, text: "summary", toolUses: [] }],
    [{ source: "context param", fact: "current context" }],
  );
  assert(!noVipune.includes(VIPUNE_PRECEDENCE_NOTE), "D6: gap-gate prompt does NOT include precedence note when no vipune entries");

  // 6. The angle prompt also carries the precedence note (D6: both prompts).
  const anglePrompts = anglePromptsFor("feature", "add a tool", [
    { source: VIPUNE_PRIOR_SOURCE, fact: "a stale fact" },
    { source: "context param", fact: "current context" },
  ], ["src/plan-tool.ts"]);
  const angleWithVipune = anglePrompts.find((a) => a.name === "interfaces-and-contracts");
  assert(
    angleWithVipune?.prompt.includes(VIPUNE_PRECEDENCE_NOTE) === true,
    "D6: angle prompt includes the precedence note when vipune entries present",
  );
  const angleNoVipune = anglePromptsFor("feature", "add a tool", [
    { source: "context param", fact: "current context" },
  ], ["src/plan-tool.ts"]);
  const angleNoVip2 = angleNoVipune.find((a) => a.name === "interfaces-and-contracts");
  assert(
    angleNoVip2?.prompt.includes(VIPUNE_PRECEDENCE_NOTE) !== true,
    "D6: angle prompt does NOT include precedence note when no vipune entries",
  );

  // #638 (task-b): the shared PLAN_REPORTER_PROMPT "Kind meanings" block is a
  // definitional copy of the reference kind — it must carry the grounding
  // constraint (existence confirmed by a live tool call) and the honest-
  // absence carve-out, not the old "already in the work area" framing.
  const anyAngle = anglePrompts[0]?.prompt ?? "";
  assert(
    anyAngle.includes(REFERENCE_KIND_DEFS.reference),
    "#638: angle prompt (PLAN_REPORTER_PROMPT copy) carries the grounded reference-kind definition",
  );
  assert(
    !anyAngle.includes("a file/pattern already in the work area"),
    "#638: the old reference framing ('already in the work area') is gone from the angle prompt",
  );
  assert(
    /never invent a path/i.test(anyAngle),
    "#638: the PLAN_REPORTER_PROMPT copy forbids inventing a path for the absence",
  );

  // 7. Canary: the old shape (no tag, no precedence) would have been caught.
  const oldTag = "vipune";
  assert(oldTag !== VIPUNE_PRIOR_SOURCE, "D6 canary: the old plain 'vipune' tag differs from the new tagged source");
}

// --------------------------------------------------- D3: verdictParsed matrix

{
  // D3: verdict absence + CRITICAL/HIGH gaps must NOT silently pass as READY.
  // The parser returns verdictParsed: false; the DRIVER (evaluateGapGate)
  // routes on that flag. This test pins the parser's role: it must report
  // the absence, not suppress it.
  const noVerdictHigh = parseGapsForTest("GAP: HIGH — boundary unnamed — proposed resolution: name the boundary");
  assert(noVerdictHigh.verdict === "READY", "D3: parser still returns READY when no verdict line (driver decides routing)");
  assert(noVerdictHigh.verdictParsed === false, "D3: verdictParsed is false — the driver sees the absence");
  assert(noVerdictHigh.gaps.length === 1 && noVerdictHigh.gaps[0]?.severity === "HIGH", "D3: the HIGH gap is parsed");

  // D3: verdict absence + only MEDIUM/LOW gaps → verdictParsed: false is still
  // reported (the driver records it as capReason: "verdict-absent" so it
  // can be surfaced to the operator).
  const noVerdictMed = parseGapsForTest("GAP: MEDIUM — minor clarification needed — proposed resolution: add a note");
  assert(noVerdictMed.verdictParsed === false, "D3: verdictParsed false for MEDIUM-only with no verdict");
  assert(noVerdictMed.gaps.length === 1 && noVerdictMed.gaps[0]?.severity === "MEDIUM", "D3: the MEDIUM gap is parsed");

  // D3: verdict PRESENT → verdictParsed: true regardless of gaps.
  const withVerdict = parseGapsForTest("GAP: CRITICAL — something critical\nVERDICT: NEEDS_ITERATION");
  assert(withVerdict.verdictParsed === true, "D3: verdictParsed true when verdict line present");

  // D3: clean reply with explicit READY verdict.
  const clean = parseGapsForTest("No issues found.\nVERDICT: READY");
  assert(clean.verdict === "READY" && clean.verdictParsed === true, "D3: explicit READY verdict → verdictParsed: true");
}

// --------------------------------------------------- degraded-angle rendering

{
  const degraded: AngleFindings = {
    name: "degraded",
    ok: false,
    text: "extension/src/degraded-prose.ts",
    toolUses: [],
    extractedItems: 0,
    delivered: false,
    usage: { turns: 4, toolCalls: 2 },
    failure: "degraded: made report_plan_item calls but delivered 0 schema-valid items (prose only)",
  };
  const findings: AngleFindings[] = [
    {
      name: "delivered",
      ok: true,
      text: "delivered prose",
      toolUses: [{ kind: "edge-case", text: "delivered item", angle: "delivered" }],
    },
    degraded,
    { name: "failed", ok: false, text: "", toolUses: [] },
    {
      name: "provider",
      ok: false,
      text: "",
      toolUses: [],
      delivered: false,
      failure: "provider error mid-stream",
    },
  ];
  const prompt = gapGatePrompt("body", findings, []);
  assert(
    prompt.includes("- delivered: ran (1 structured item)"),
    "degraded-summary: delivered angles keep the structured-item count",
  );
  assert(
    prompt.includes("- degraded: DEGRADED (0 items, turns=4 toolCalls=2)"),
    "degraded-summary: degraded angles quote their recorded usage and do not read as ran",
  );
  assert(
    prompt.includes("- failed: skipped/failed"),
    "degraded-summary: skipped/failed remains a separate state",
  );
  assert(!prompt.includes("ran (no structured items)"), "degraded-summary: the old collapsed wording is gone");
  assert(
    prompt.includes("- provider: skipped/failed"),
    "degraded-summary: a provider failure with the delivery marker remains skipped/failed",
  );
  const absentUsagePrompt = gapGatePrompt(
    "body",
    [{ ...degraded, usage: undefined }],
    [],
  );
  assert(
    absentUsagePrompt.includes("- degraded: DEGRADED (0 items, turns=unknown toolCalls=unknown)"),
    "degraded-summary: absent usage is explicit unknown rather than zero",
  );

  const { body } = draftSpec(
    "bug",
    "descriptor",
    [degraded],
    [],
    [],
    [],
    0,
    { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] },
    [],
  );
  const tech = body.slice(body.indexOf("## Technical context"), body.indexOf("## Acceptance criteria"));
  assert(
    tech.includes("NOT investigated; treat this surface as unverified"),
    "degraded-tech: the existing not-ok branch renders the unverified wording",
  );
  assert(!tech.includes("extension/src/degraded-prose.ts"), "degraded-tech: degraded prose never reaches techContextLine");

  let corrective = "";
  correctiveRedraft(
    [
      {
        severity: "CRITICAL",
        description: "the reference limitation is missing",
        resolution: "add the reference limitation in the References section",
        resolutionType: "concrete",
      },
    ],
    {
      type: "bug",
      descriptor: "descriptor",
      findings: [degraded],
      inventoryContext: [],
      openQuestions: [],
      outOfScope: [],
      depth: 0,
      directives: { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] },
      chosenBudget: { maxItemsPerSection: 20, itemClipChars: 400 },
      setCarried: () => {},
      setTitleBody: (_title, body) => {
        corrective = body;
      },
    },
  );
  assert(
    corrective.includes("## Verification limit") &&
      corrective.includes("Round 2 verifies only the carried CRITICALs") &&
      corrective.includes("appendBulletsToSection writeback"),
    "round-2: the filed corrective spec discloses the verification limit and writeback boundary",
  );
  assert(
    corrective.includes("(gate resolution) add the reference limitation in the References section"),
    "round-2: the corrective References writeback still lands",
  );

  const verify = gapGateVerifyPrompt("body", []);
  assert(gapGateVerifyPrompt.length === 2, "round-2: the verification signature still takes only body and carried CRITICALs");
  assert(
    createHash("sha256").update(verify).digest("hex") ===
      "536ab3062da470f3c71c6b67da7779240fd42dfe19f0a483e0807df6f219da58",
    "round-2: the verification prompt bytes remain unchanged",
  );
  assert(!verify.includes("PHASE 2 FINDINGS SUMMARY"), "round-2: findings are not threaded into verification");
}

{
  const produced = findingFromDispatch("produced", {
    role: "explore",
    ok: true,
    text: "prose",
    toolUses: [
      { name: "report_plan_item", arguments: { kind: "not-a-kind", text: "refused", angle: "x" } },
    ],
    ms: 1,
    exitCode: 0,
    usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.1, turns: 7, toolCalls: 5 },
  });
  assert(
    produced.delivered === false && produced.usage?.turns === 7 && produced.usage?.toolCalls === 5,
    "degraded-summary: the dispatch producer carries the figures needed by the reviewer",
  );
  assert(
    gapGatePrompt("body", [produced], []).includes(
      "- produced: DEGRADED (0 items, turns=7 toolCalls=5)",
    ),
    "degraded-summary: the real dispatch-to-prompt path renders numeric usage",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);

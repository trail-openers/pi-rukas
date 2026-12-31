#!/usr/bin/env bun
/**
 * The plan-title contract (#858, #1773):
 *
 *   - a descriptor that fits renders verbatim after the type prefix,
 *   - a long one is derived from its first sentence or clause and capped at
 *     72 characters including the prefix,
 *   - a summary that already opens with the prefix carries it once,
 *   - the cut backs off at a space, with no ellipsis or unclosed markup,
 *   - start_plan_driver asks once for a title that cannot fit (plan-title-ask.ts).
 *
 * Also carries the D4 operator-typed-field precedence block (moved from
 * test-plan-gap-parser.ts along the same seam).
 */

import {
  PRIOR_CONTEXT_CHILD_PROMPT_CAP,
  draftSpec,
  parseOperatorDirectives,
  renderPriorContext,
} from "../src/plan-draft.ts";
import { planTitleAsk } from "../src/plan-title-ask.ts";
import { isStubTitle, planTitle } from "../src/plan-types.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ------------------------------------------------- unit: planTitle (moved with the draft)

{
  const t = planTitle("add a start_plan_driver tool for the plan pipeline", "feature");
  assert(t.startsWith("feat: "), `title prefix: ${t}`);
  // #858: a short descriptor that fits the 72-char total budget renders
  // verbatim after the prefix — unchanged by the new derivation.
  assert(
    t === "feat: add a start_plan_driver tool for the plan pipeline",
    "title: a fitting descriptor is unchanged (no clause cut)",
  );
}

// #2184: a long descriptor is derived from its FIRST SENTENCE or clause and
// capped at the total budget; a caller-written title is used when it fits.
{
  const d =
    "Make report_workstream accept a planner's call when one workstream is malformed. Today one bad row refuses the whole call, and every other workstream is lost with it.";
  const t = planTitle(d, "bug");
  assert(
    t === "Bug: Make report_workstream accept a planner's call when one workstream",
    `#2184: the first sentence is bounded at a word (got ${JSON.stringify(t)})`,
  );
  // #2184: a cut must not leave the dangling phrase "when one".
  const issue1744 =
    "report_workstream refuses a planner's whole call when one workstream row fails validation, so every valid workstream in the call is lost";
  const t1744 = planTitle(issue1744, "bug");
  assert(
    t1744 === "Bug: report_workstream refuses a planner's whole call",
    `#2184: the long descriptor is capped without a dangling phrase (got ${JSON.stringify(t1744)})`,
  );
  const given = planTitle(d, "bug", "Accept a planner's call when one workstream is malformed");
  assert(
    given === "Bug: Accept a planner's call when one workstream is malformed",
    `#1773: a caller-written title is used as given (got ${JSON.stringify(given)})`,
  );
  assert(!t.includes("…") && !given.includes("…"), "#1773: no ellipsis in any title");
}

// #1773: a descriptor that already carries the type prefix gets it once.
{
  const t = planTitle("EPIC: Quality-gated releases", "epic");
  assert(
    t === "EPIC: Quality-gated releases",
    `#1773: no doubled EPIC prefix (got ${JSON.stringify(t)})`,
  );
  const g = planTitle("descriptor", "bug", "Bug: the parser drops a row");
  assert(
    g === "Bug: the parser drops a row",
    `#1773: a title with the prefix gets it once (got ${JSON.stringify(g)})`,
  );
}

// The dangling-connector strip is ONE-PASS, including on an unclipped
// descriptor: remove the connector, but never repeatedly eat the phrase.
{
  const t1 = planTitle("the tool registers with", "feature");
  assert(
    t1 === "feat: the tool registers",
    `#2184: an unclipped dangling connector is removed once (got ${JSON.stringify(t1)})`,
  );
  const t2 = planTitle("add a seam to", "feature");
  assert(
    t2 === "feat: add a seam",
    `#2184: a second dangling connector is removed once (got ${JSON.stringify(t2)})`,
  );
  const t3 = planTitle("remove the guard of", "chore");
  assert(
    t3 === "chore: remove the guard",
    `#2184: punctuation and a connector are cleaned without a loop (got ${JSON.stringify(t3)})`,
  );
  assert(
    planTitle("fix and or", "bug") === "Bug: fix and",
    "the connector cleanup remains one-pass",
  );
}

// #2184: the total budget is 72 including the prefix, lands on a word, keeps
// the prefix and adds no ellipsis.
{
  const t = planTitle(`${"word ".repeat(80)}end`, "bug");
  assert(t.length <= 72, `#2184: the derived title fits the total budget (${t.length})`);
  assert(t.length <= 256, `#2184: the derived title also fits the forge limit (${t.length})`);
  assert(
    t.startsWith("Bug: ") && t.endsWith("word"),
    "#2184: the budget cut keeps the prefix and a whole word",
  );
  assert(!t.includes("…"), "#2184: the budget cut carries NO ellipsis");
}

// #2184: the tool asks ONCE per descriptor for a title that does not fit,
// then uses the bounded title derivation. A usable descriptor needs no ask.
{
  const d = "Make the plan driver careful about titles.";
  const long = `Make the plan driver ${"really ".repeat(12)}careful about titles`;
  const first = planTitleAsk(d, "feature", long);
  assert(
    first?.includes("at most 72 characters") === true,
    `#1773: an over-budget title is asked for (${first})`,
  );
  assert(
    planTitleAsk(d, "feature", long) === undefined,
    "#1773: the second call for the descriptor is not asked again",
  );
  assert(
    planTitleAsk(`${long}.`, "feature", undefined) === undefined,
    "#1773: a descriptor with a usable word boundary is not asked",
  );
  assert(
    planTitleAsk("Another descriptor.", "feature", "Keep plan titles whole") === undefined,
    "#1773: a fitting title passes first time",
  );
}

// D4: operator-supplied typed fields take precedence over specialist output.
// (Moved from test-plan-gap-parser.ts along the 500-line seam.)
{
  // All five heading forms must parse: plain, ##, ===, **, and === with parenthetical.
  const directives = parseOperatorDirectives(
    "ACCEPTANCE CRITERIA:\n- the tool registers\n- dryRun never files\n\nPITFALLS:\n- a child killed mid-flight reports toolUses: []\n\nOUT OF SCOPE:\n- the /work driver is unchanged",
  );
  assert(
    directives.acceptanceCriteria.length === 2,
    "D4: ACCEPTANCE CRITERIA block → 2 typed items (plain heading)",
  );
  assert(
    directives.acceptanceCriteria[0] === "the tool registers",
    "first acceptance criterion verbatim",
  );
  assert(directives.pitfalls.length === 1, "D4: PITFALLS block → 1 typed item (plain heading)");
  assert(
    directives.outOfScope.length === 1,
    "D4: OUT OF SCOPE block → 1 typed item (plain heading)",
  );
  const free = parseOperatorDirectives("just some prior context fact");
  assert(
    free.acceptanceCriteria.length === 0 &&
      free.pitfalls.length === 0 &&
      free.outOfScope.length === 0,
    "D4: context without recognized headings stays pure prior context",
  );
  const { body } = draftSpec("feature", "descriptor", [], [], [], [], 0, directives, []);
  const acSection = body.slice(
    body.indexOf("## Acceptance criteria"),
    body.indexOf("## References"),
  );
  assert(
    acSection.includes("the tool registers") && acSection.includes("dryRun never files"),
    "D4: operator ACCEPTANCE CRITERIA block reaches the typed Acceptance criteria section",
  );
  const oos = body.slice(body.indexOf("## Out of scope"));
  assert(
    oos.includes("the /work driver is unchanged"),
    "D4: operator OUT OF SCOPE block reaches the Out of scope section",
  );
  const edge = body.slice(body.indexOf("## Edge cases"));
  assert(
    edge.includes("a child killed mid-flight reports toolUses: []"),
    "D4: operator PITFALLS block reaches the Edge cases section",
  );
}

// --------------------------------- D4: all five heading forms
// (Moved from test-plan-gap-parser.ts along the 500-line seam.)

{
  // --------------------------------- D4: all five heading forms
  // === ACCEPTANCE CRITERIA === — the operator's most common heading form.
  // The trailing === must be consumed by the heading regex, not leaked into
  // the section as an item (negative canary below pins this).
  const eq = parseOperatorDirectives(
    "=== ACCEPTANCE CRITERIA ===\n- criterion one\n- criterion two",
  );
  assert(
    eq.acceptanceCriteria.length === 2,
    `D4: '=== ACCEPTANCE CRITERIA ===' parses (${eq.acceptanceCriteria.length} items)`,
  );
  assert(eq.acceptanceCriteria[0] === "criterion one", "D4: === heading: first item verbatim");

  // **ACCEPTANCE CRITERIA** — bold markdown
  const bold = parseOperatorDirectives("**ACCEPTANCE CRITERIA**\n- criterion bold");
  assert(
    bold.acceptanceCriteria.length === 1,
    `D4: '**ACCEPTANCE CRITERIA**' parses (${bold.acceptanceCriteria.length} items)`,
  );
  assert(bold.acceptanceCriteria[0] === "criterion bold", "D4: ** heading: item verbatim");

  // === ACCEPTANCE CRITERIA (use verbatim) === — parenthetical inside ===
  const paren = parseOperatorDirectives(
    "=== ACCEPTANCE CRITERIA (use verbatim) ===\n- verbatim item",
  );
  assert(
    paren.acceptanceCriteria.length === 1,
    `D4: '=== ACCEPTANCE CRITERIA (use verbatim) ===' parses (${paren.acceptanceCriteria.length} items)`,
  );
  assert(
    paren.acceptanceCriteria[0] === "verbatim item",
    "D4: parenthetical heading: item verbatim",
  );

  // ## ACCEPTANCE CRITERIA — hash heading (already worked before D4, pin it)
  const hash = parseOperatorDirectives("## ACCEPTANCE CRITERIA\n- hash item");
  assert(
    hash.acceptanceCriteria.length === 1,
    `D4: '## ACCEPTANCE CRITERIA' parses (${hash.acceptanceCriteria.length} items)`,
  );

  // *PITFALLS* — single-asterisk italic (was silently dropped before D4)
  const italic = parseOperatorDirectives("*PITFALLS*\n- italic pitfall");
  assert(italic.pitfalls.length === 1, `D4: '*PITFALLS*' parses (${italic.pitfalls.length} items)`);
  assert(italic.pitfalls[0] === "italic pitfall", "D4: * heading: item verbatim");

  // === OUT OF SCOPE === — same form for a different section
  const eqOos = parseOperatorDirectives("=== OUT OF SCOPE ===\n- oos item");
  assert(
    eqOos.outOfScope.length === 1,
    `D4: '=== OUT OF SCOPE ===' parses (${eqOos.outOfScope.length} items)`,
  );

  // Negative canary: the trailing === must NOT be captured as an item.
  // (If the regex didn't consume the right wrapper, '===' would appear as
  // the first 'item' — the old shape.)
  assert(
    !eq.acceptanceCriteria.some((s) => s === "===" || s === "*" || s.includes("===")),
    "D4 canary: trailing wrapper chars are not captured as items",
  );

  // Negative canary: a line that is NOT a heading must not trigger a section
  const notHeading = parseOperatorDirectives(
    "the acceptance criteria are listed below\n- this is prose, not a heading",
  );
  assert(
    notHeading.acceptanceCriteria.length === 0,
    "D4 canary: prose mentioning 'acceptance criteria' does NOT create a section",
  );
}

// --------------------------------------------------- #633: renderPriorContext cap

{
  // Fix 3 (PERFORMANCE): the prior-context block rendered into CHILD prompts
  // (angle prompts + gap gate) is capped at ~2000 chars TOTAL, not per item.
  // A >2000-char context produces a capped prompt for children with a
  // truncation marker; the full text still reaches draftSpec (the filed body).

  // 1. Empty context → empty string (no header, no marker).
  assert(renderPriorContext([]) === "", "renderPriorContext: empty → empty string");

  // 2. Short context (well under the cap) → rendered in full, no marker.
  const short = renderPriorContext([
    { source: "vipune", fact: "the dispatch seam is in plan-driver.ts" },
    { source: "issue #12 (open)", fact: "prior work on the plan pipeline" },
  ]);
  assert(
    short.includes("- [vipune] the dispatch seam is in plan-driver.ts"),
    "short: item 1 rendered",
  );
  assert(
    short.includes("- [issue #12 (open)] prior work on the plan pipeline"),
    "short: item 2 rendered",
  );
  assert(!short.includes("[truncated]"), "short: no truncation marker when under the cap");

  // 3. Long context (exceeds the cap) → truncated with a marker, items preserved
  //    in order up to the cap, remainder dropped.
  const longItems: { source: string; fact: string }[] = [];
  for (let i = 0; i < 30; i++) {
    longItems.push({
      source: "vipune",
      fact: `prior context line ${i} — ${"x".repeat(100)} (padding to exceed the cap)`,
    });
  }
  const totalLen = longItems.map((p) => `- [${p.source}] ${p.fact}`).join("\n").length;
  assert(
    totalLen > PRIOR_CONTEXT_CHILD_PROMPT_CAP,
    `precondition: total context (${totalLen} chars) exceeds cap (${PRIOR_CONTEXT_CHILD_PROMPT_CAP})`,
  );
  const long = renderPriorContext(longItems);
  assert(
    long.length <= PRIOR_CONTEXT_CHILD_PROMPT_CAP + 200,
    "long: rendered length is capped (within cap + marker overhead)",
  );
  assert(long.includes("[truncated]"), "long: truncation marker is present");
  assert(long.includes("prior context line 0"), "long: first item is preserved");
  // The last item (line 29) should be dropped — the marker says so.
  const truncatedCount =
    longItems.length - (long.match(/- \[vipune\] prior context line/g) ?? []).length;
  assert(truncatedCount > 0, `long: ${truncatedCount} item(s) truncated`);
  // Post-disclosure-fix marker format: "N item(s) clipped and M item(s)
  // omitted" (an item that fits partially is CLIPPED to the remaining
  // budget rather than dropped whole — the clipped line still counts as
  // kept above, so truncatedCount is the fully-omitted tail).
  assert(
    long.includes(`${truncatedCount} item(s) omitted`),
    "long: the marker states how many items were omitted",
  );
  // Items are preserved in order (the first N fit, the rest are dropped).
  const lineNumbers = [...long.matchAll(/prior context line (\d+)/g)].map((m) => Number(m[1]));
  const isOrdered = lineNumbers.every((n, i) => i === 0 || n > lineNumbers[i - 1]!);
  assert(isOrdered, "long: preserved items are in order (no reordering)");

  // 4. The full unclipped context still reaches draftSpec (the filed body).
  //    draftSpec renders priorContext uncapped — this test confirms the cap
  //    is at the CHILD-PROMPT render site only, not at the filed body.
  const NO_DIRS = { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] };
  const { body } = draftSpec("feature", "descriptor", [], longItems, [], [], 0, NO_DIRS, []);
  const ctxSection = body.slice(
    body.indexOf("## Prior context inventory"),
    body.indexOf("## Technical context"),
  );
  assert(ctxSection.includes("prior context line 0"), "draftSpec: first long item in filed body");
  assert(
    ctxSection.includes("prior context line 29"),
    "draftSpec: last long item (line 29) in filed body — full uncapped context",
  );
  assert(
    !ctxSection.includes("[truncated]"),
    "draftSpec: no truncation marker in the filed body (full context)",
  );
}

// The field descriptors must not survive as clipped or unclosed titles.
{
  const temp = planTitle(
    "pi-rukas leaves its per-run temp directories (lean-build-*, lean",
    "bug",
  );
  assert(
    temp === "Bug: pi-rukas leaves its per-run temp directories",
    `unclosed parenthesis is removed with its fragment (got ${JSON.stringify(temp)})`,
  );
  const merge = planTitle(
    "Every merge path in pi-rukas (the /work driver's merged step",
    "feature",
  );
  assert(
    merge === "feat: Every merge path in pi-rukas",
    `the second clipped field descriptor is readable (got ${JSON.stringify(merge)})`,
  );
  const env = planTitle(
    "With PI_ENSEMBLE_LEAN_ISSUE_PROSE=0, lean's specify, challenge and more",
    "bug",
  );
  assert(
    env === "Bug: With PI_ENSEMBLE_LEAN_ISSUE_PROSE=0, lean's specify, challenge",
    `the 72-character cut backs off at a space and strips one connector (got ${JSON.stringify(env)})`,
  );
  const colon = planTitle("fix the parser: retry transient failures", "bug");
  assert(colon === "Bug: fix the parser", `the first colon clause wins (got ${JSON.stringify(colon)})`);
  const dash = planTitle("repair the parser -", "bug");
  assert(dash === "Bug: repair the parser", `a dangling dash is removed (got ${JSON.stringify(dash)})`);
  const tightColon = planTitle("fix the parser:retry transient failures", "bug");
  assert(
    tightColon === "Bug: fix the parser",
    `a colon clause does not need a following space (got ${JSON.stringify(tightColon)})`,
  );
  const tightSemicolon = planTitle("fix the parser;retry transient failures", "bug");
  assert(
    tightSemicolon === "Bug: fix the parser",
    `a semicolon clause does not need a following space (got ${JSON.stringify(tightSemicolon)})`,
  );
  const connector = planTitle("fix the parser and", "bug");
  assert(
    connector === "Bug: fix the parser",
    `an unclipped trailing connector is removed (got ${JSON.stringify(connector)})`,
  );
  const mixed = planTitle("fix (retry `helper)", "bug");
  assert(
    mixed === "Bug: fix",
    `mixed unclosed markup leaves neither delimiter open (got ${JSON.stringify(mixed)})`,
  );
}

// Clauses, existing prefixes, balanced markup, and the total budget.
{
  const clause = planTitle(
    "add a start_plan_driver tool for the plan pipeline; it should gate issue creation",
    "feature",
  );
  assert(
    clause === "feat: add a start_plan_driver tool for the plan pipeline",
    `the first clause wins (got ${JSON.stringify(clause)})`,
  );
  const prefixed = planTitle("fix(work): the queue halts", "feature");
  assert(
    prefixed === "feat: the queue halts",
    `a conventional prefix is stripped before the plan prefix is added (got ${JSON.stringify(prefixed)})`,
  );
  assert(
    planTitle("fix(work)!: the queue halts", "feature") === "feat: the queue halts",
    "a breaking conventional prefix is stripped too",
  );
  assert(
    planTitle("fix!(work): the queue halts", "feature") === "feat: the queue halts",
    "the legacy breaking-prefix order is stripped too",
  );
  const doubled = planTitle("Bug: Bug: the driver leaves temp dirs", "bug");
  assert(
    doubled === "Bug: the driver leaves temp dirs",
    `a leading plan prefix is never doubled (got ${JSON.stringify(doubled)})`,
  );
  const markup = planTitle("fix `retry` handling (with backoff)", "bug");
  assert(
    markup === "Bug: fix `retry` handling (with backoff)",
    `balanced backticks and parentheses survive (got ${JSON.stringify(markup)})`,
  );
  const unclosed = planTitle("repair `retry helper and timeout", "bug");
  assert(
    unclosed === "Bug: repair",
    `an unclosed backtick removes its fragment (got ${JSON.stringify(unclosed)})`,
  );
  const long = planTitle(
    "Make report_workstream accept a planner's call when one workstream is malformed. Today one bad row refuses the whole call.",
    "bug",
  );
  assert(
    long === "Bug: Make report_workstream accept a planner's call when one workstream",
    `a long first sentence is capped at 72 including the prefix (got ${JSON.stringify(long)})`,
  );
  assert(long.length <= 72 && !long.includes("…"), "the long title is bounded without an ellipsis");
}

// A token with no legal word boundary is a refusal sentinel, never a
// mid-word 72-character title. The tool asks for a shorter title instead.
{
  const token = "x".repeat(100);
  const title = planTitle(token, "bug");
  assert(title === "Bug: ", `an unbounded token does not emit a partial word (got ${JSON.stringify(title)})`);
  assert(isStubTitle(title), "the refusal sentinel cannot be filed");
  const ask = planTitleAsk(token, "bug", undefined);
  assert(
    ask?.includes("shorter") === true && ask.includes("72 characters"),
    `the title-length path asks for a shorter title (got ${JSON.stringify(ask)})`,
  );
}

// The shared predicate recognises every type word after prefix/punctuation trimming.
{
  for (const title of [
    "Bug: Bug",
    "feat: Feature",
    "chore: Chore",
    "fix: FIX!",
    "feat: feat",
    "spike: spike",
    "research: Research",
    "EPIC: epic",
    "Bug: —bug—",
    "fix: _fix_",
    "Bug:",
    "Bug: !!!",
  ]) {
    assert(isStubTitle(title) === true, `stub predicate refuses ${JSON.stringify(title)}`);
  }
  assert(
    isStubTitle("Bug: the parser drops a row") === false,
    "a real description is not a stub",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);

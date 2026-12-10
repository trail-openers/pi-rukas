#!/usr/bin/env bun
/**
 * #2943 AC2 + AC4 — a reviewer a bound ENDED keeps its findings, and the report says
 * which bound, at what cost.
 *
 * The field evidence is two lean proof reviews that spent 359 and 375 turns and 60 M
 * tokens each and reported nothing. The shape behind it: a lens child files findings
 * through `report_finding` tool calls, and the row built for a killed child kept only the
 * child's PROSE. A wanderer never writes a closing summary, so `hasEvidence` answered no,
 * `kept` was `[]`, and the round had no way to tell "found nothing" from "never got to
 * report". Only the wall-clock end kept anything at all.
 *
 * This pins the three things the criterion names — the findings survive, the bound is
 * named, and the verdict says incomplete and never approved — plus the AC4 rendering of
 * the bound's turns, tokens and last message. It does NOT change what the gate judges:
 * a bounded lane stays `blocked` and the round stays incomplete, which is asserted here
 * precisely because that is the row the rest of the system must keep reading.
 */

import { extractFindings } from "../src/lens-findings-extract.ts";
import { failedLensRow } from "../src/lens-review-child-failure.ts";
import { boundedPartialSuffix } from "../src/lens-review-render.ts";
import type { PiContentBlock } from "../src/pi-event-shapes.ts";
import type { LensRunResult } from "../src/lens-review-types.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const LENS = "code-review-security";

/** A `report_finding` call — the ONLY way a lens child files a finding. */
function reported(severity: string, title: string, path: string): PiContentBlock {
  return {
    type: "toolCall",
    id: `f-${title}`,
    name: "report_finding",
    arguments: { lens: LENS, severity, title, path, line: 7 },
  } as unknown as PiContentBlock;
}

function killedWith(
  killCause: DispatchResult["killCause"],
  blocks: PiContentBlock[],
  extra: Partial<DispatchResult> = {},
): DispatchResult {
  return {
    role: "code-review-specialist",
    ok: false,
    exitCode: null,
    killCause,
    ms: 2_400_000,
    toolUses: blocks,
    // No `text`: the wanderer never wrote a closing summary — that is the whole shape.
    ...extra,
  } as unknown as DispatchResult;
}

function row(result: DispatchResult, findings: ReturnType<typeof extractFindings>["findings"]) {
  return failedLensRow({ lens: LENS, result, attempts: 1, findings, startMs: 0, boundMs: 1_800_000 });
}

const F1 = reported("HIGH", "unsanitised path in the loader", "src/loader.ts");
const F2 = reported("MEDIUM", "missing rate limit", "src/api.ts");

// (S1) AC2: a reviewer that a bound ENDED while it was working is a lane that did NOT give a
// verdict, so it counts as not reviewed. The findings themselves were never at risk (a killed
// child's `report_finding` calls are extracted whatever killed it) — what was wrong is that
// `hasEvidence` reads the child's PROSE, so a wanderer that wrote no closing summary came back
// `blocked: false` with no reason: a lane with no verdict counted as a reviewed lane, and the
// round could report a covered review while the stalled lane's findings sat there unweighed.
for (const cause of ["inactivity", "tool-inactivity", "no-progress", "stall", "child-bound"] as const) {
  const result = killedWith(cause, [F1, F2]);
  const { findings } = extractFindings(result.toolUses, LENS);
  assert(findings.length === 2, `(S1) the child did file two findings before "${cause}" ended it`);
  const r = row(result, findings);
  assert(
    r.findings.length === 2,
    `(S1) a lane killed by "${cause}" keeps its two filed findings (${String(r.findings.length)})`,
  );
  assert(r.blocked === true, `(S1) "${cause}" — and the lane still counts as not reviewed`);
  assert(r.ok === false, `(S1) "${cause}" — and the dispatch is not reported as a success`);
  assert(
    typeof r.parseError === "string" && /no verdict/i.test(r.parseError),
    `(S1) "${cause}" — the row says it never gave a verdict (${String(r.parseError)})`,
  );
}

// (S1b) the self-inflicted cap kills already kept their findings (#952): the rule is extended,
// not re-invented, and these rows must not change.
for (const cause of ["token-budget", "loop", "review-skill-reread"] as const) {
  const result = killedWith(cause, [F1, F2]);
  const { findings } = extractFindings(result.toolUses, LENS);
  const r = row(result, findings);
  assert(r.findings.length === 2, `(S1b) "${cause}" keeps its findings as before (${String(r.findings.length)})`);
}

// (S2) the wall-clock end keeps working exactly as before (#1564): kept, blocked, named.
{
  const result = killedWith("child-bound", [F1], { killBudgetMs: 1_800_000 });
  const { findings } = extractFindings(result.toolUses, LENS);
  const r = row(result, findings);
  assert(r.findings.length === 1, `(S2) child-bound still keeps its findings (${String(r.findings.length)})`);
  assert(r.blocked === true, "(S2) child-bound still blocks the lane");
  assert(/-min/.test(r.parseError ?? ""), "(S2) child-bound still names the bound in minutes");
}

// (S3) NEGATIVE ROW: a killed child that filed NOTHING keeps nothing and is blocked — the
// kept-findings rule must not become a rule that invents evidence for a silent child. A text
// "summary" from a non-cap kill is pre-kill narration (#966) and still buys nothing.
{
  const result = { ...killedWith("token-budget", []), text: undefined } as unknown as DispatchResult;
  const { findings } = extractFindings(result.toolUses, LENS);
  const r = row(result, findings);
  assert(r.findings.length === 0, "(S3) a silent killed lane keeps nothing");
  assert(r.blocked === true, "(S3) and stays blocked");
}

// (S4) A clean `ok: true` child is NOT touched by any of this (the gate's own judgement).
{
  const r = row(killedWith(undefined, [F1], { ok: true, exitCode: 0 }), []);
  assert(r.blocked === true, "(S4) the failed-path judgement itself is unchanged for other causes");
}

// (S5) AC4: the bound's facts reach the report row beside the verdict.
{
  const result = killedWith("token-budget", [F1], {
    tokenBudget: { budget: 60_000_000, used: 60_204_875 },
    boundedPartial: {
      bound: "token-budget",
      turns: 359,
      tokens: 60_204_875,
      budgetTokens: 60_000_000,
      lastMessage: "I'll start by orienting on the repo.",
    },
  });
  const { findings } = extractFindings(result.toolUses, LENS);
  const r = row(result, findings);
  assert(r.boundedPartial?.bound === "token-budget", "(S4) the bound name reaches the lane row");
  assert(r.boundedPartial?.turns === 359, "(S4) with the turns it spent");
  const line = boundedPartialSuffix(r);
  assert(
    /359 turns/.test(line) && /tokens/.test(line) && /token-budget/.test(line),
    `(S4) the row prints turns, tokens and the bound (${line})`,
  );
  assert(
    /orienting/.test(line) && /findings kept/i.test(line),
    "(S4) and the message it was holding, beside 'findings kept'",
  );
}

// (S6) a lane no bound ended renders byte-identically (no suffix at all).
{
  const r: LensRunResult = {
    lens: LENS,
    ok: true,
    ms: 1000,
    startMs: 0,
    findings: [],
    attempts: 1,
    blocked: false,
  };
  assert(boundedPartialSuffix(r) === "", "(S6) an uncut lane gains no suffix");
}

// (S7) AC2's other half: the verdict a bounded lane produces is INCOMPLETE, never approved.
// `blocked` is the gate's weighing, so a bounded lane with findings must still make the
// round incomplete — this is the row AC6 promises is unchanged.
{
  const result = killedWith("inactivity", [F1, F2]);
  const { findings } = extractFindings(result.toolUses, LENS);
  const r = row(result, findings);
  const rows = [r, { ...r, lens: "code-review-performance", blocked: false, ok: true }];
  const anyBlocked = rows.some((x) => x.blocked);
  assert(anyBlocked, "(S7) a round holding a bounded lane is still incomplete — never approved");
}

process.exit(exit);

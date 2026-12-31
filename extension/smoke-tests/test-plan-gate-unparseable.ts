#!/usr/bin/env bun
/**
 * The gap gate FAILS CLOSED on an unparseable review (operator bug report,
 * 2026-09-09: the synthetic `[MEDIUM] no structured gaps parsed → proceed`
 * gap made an unreadable review a guaranteed pass under CRITICAL-only
 * blocking — fired twice in six fixture rounds, both escapes filed real
 * contradictions).
 *
 * Pins the report's outcome table:
 *   valid + 0 findings            → Reviewed  → FILED, dispositions '(none)'
 *   valid + MEDIUM/LOW only       → Reviewed  → FILED with residual
 *   valid + ≥1 CRITICAL           → Reviewed  → BLOCKED (cap-surface)
 *   empty reply                   → Unavail.  → NOT filed (review-unparseable)
 *   prose, no markers, no verdict → Unavail.  → NOT filed (after ONE strict retry)
 *   truncated (gaps, no verdict)  → Reviewed  → D3 handling (CRITICAL blocks)
 *   dispatch failure              → Unavail.  → NOT filed (gate-unavailable)
 * ...and the load-bearing invariant: NO reply shape reaches `filed: true`
 * without a parsed review (a verdict line or GAP: findings).
 */

import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { runGapGateLoop } from "../src/plan-gaps.ts";
import type { PlanChildDuration } from "../src/plan-child-timing.ts";
import {
  FILING_ROOT,
  forgeStub,
  gatePrompts,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  makeDispatchStub,
} from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

installForgeStub();
installOfflineVipuneStub();
installNoPlanCacheStub();
const DESCRIPTOR = "add a start_plan_driver tool for the plan pipeline in extension";

async function run(gateReplies: string[] | string) {
  forgeStub.created.length = 0;
  forgeStub.mode = "ok";
  gatePrompts.length = 0;
  setPlanDispatch(makeDispatchStub(gateReplies) as never);
  const r = await runPlanPipeline({} as never, { descriptor: DESCRIPTOR }, await FILING_ROOT);
  setPlanDispatch(null);
  return r;
}

{
  // Reviewed, clean: READY + zero markers → FILED, zero gaps.
  const r = await run("All sections are sound. Nothing to flag.\nVERDICT: READY");
  assert(r.filed === true, "clean review files");
  assert(r.gaps.length === 0, "clean review carries ZERO gaps (no synthetic fallback)");
  assert(gatePrompts.length === 1, "clean review: one gate dispatch, no retry");
}

{
  // Reviewed, MEDIUM/LOW only → FILED with residual disclosure.
  const r = await run(
    "GAP: MEDIUM — clarify the boundary — proposed resolution: sharpen it\nVERDICT: NEEDS_ITERATION",
  );
  assert(
    r.filed === true && r.capReason === "residual-medium-low",
    "MEDIUM-only review files with residual",
  );
  assert(
    (forgeStub.created[0]?.body ?? "").includes("Residual gap-gate findings"),
    "…and discloses it",
  );
}

{
  // Reviewed, CRITICAL persists both rounds → BLOCKED.
  // (#1132: no longer blocked — at the cap, FILED with the CRITICAL as an open point.)
  const r = await run([
    "GAP: CRITICAL — contradiction A\nVERDICT: NEEDS_ITERATION",
    "GAP: CRITICAL — contradiction A\nVERDICT: NEEDS_ITERATION",
  ]);
  assert(
    r.filed === true &&
      r.capReason === "unresolved-blocking" &&
      (forgeStub.created[0]?.body ?? "").includes("## Open points"),
    "CRITICAL review files at the cap with the open point listed",
  );
}

{
  // Empty reply → strict retry → still empty → review-unparseable, NOT filed.
  const r = await run(["", ""]);
  assert(r.filed === false, "empty review does NOT file");
  assert(r.capReason === "review-unparseable", `capReason review-unparseable (got ${r.capReason})`);
  assert(r.filingFailure?.reason === "review-unparseable", "filingFailure carries the reason");
  assert(gatePrompts.length === 2, `exactly ONE strict retry (${gatePrompts.length} dispatches)`);
  assert(
    /STRICT OUTPUT CONTRACT/.test(gatePrompts[1] ?? ""),
    "the retry prompt carries the strict output contract",
  );
  const rounds = r.childDurations?.filter((row) => row.kind === "gap-gate") ?? [];
  assert(
    rounds.length === 2 && rounds[0]?.name === "plan-gap-gate-1" && rounds[1]?.name === "plan-gap-gate-1r",
    "child timings: initial and strict-retry rounds are separate rows",
  );
  assert(rounds[1]?.retry === true && rounds[0]?.retry !== true, "child timings: retry tag is distinct");
  assert(rounds.every((row) => typeof row.durationMs === "number" && row.durationMs >= 0), "child timings: both rounds have durations");
}

{
  // Prose with no markers and no verdict → retry → same → NOT filed, raw head kept.
  const raw = "I reviewed everything carefully and it seems broadly reasonable to me.";
  const r = await run([raw, raw]);
  assert(
    r.filed === false && r.capReason === "review-unparseable",
    "markerless prose does NOT file",
  );
  assert(
    (r.filingFailure?.detail ?? "").includes("broadly reasonable"),
    "the raw reviewer output head travels in the detail (parser-vs-prompt drift is diagnosable)",
  );
}

{
  // Retry RESCUES a transient format miss: unparseable round 1, valid retry.
  const r = await run(["total garbage with no structure", "VERDICT: READY"]);
  assert(r.filed === true && r.gaps.length === 0, "a rescued retry files as a clean review");
  assert(gatePrompts.length === 2, "…after exactly one retry dispatch");
}

{
  // The loop seam itself owns the retry row, independent of pipeline stubs.
  const observed: PlanChildDuration[] = [];
  let call = 0;
  const direct = await runGapGateLoop(
    (spec, opts) => {
      call++;
      return Promise.resolve({
        ok: true,
        text: call === 1 ? "not structured" : "VERDICT: READY",
        toolUses: [],
        ms: call === 1 ? 11 : 22,
        model: call === 1 ? "gate-a" : "gate-b",
      });
    },
    () => "gate prompt",
    2,
    () => {},
    undefined,
    (row) => observed.push(row),
  );
  assert(
    direct.childDurations?.length === 2 &&
      direct.childDurations[0]?.durationMs === 11 &&
      direct.childDurations[1]?.durationMs === 22 &&
      direct.childDurations[1]?.retry === true &&
      direct.childDurations[1]?.model === "gate-b",
    "runGapGateLoop: strict retry carries its own duration and model",
  );
  assert(observed.length === 2, "runGapGateLoop: rows are also streamed to the driver");
}

{
  // Truncated mid-structure: GAP lines present, verdict missing → REVIEWED
  // (D3): CRITICAL without a verdict routes to iteration, then blocks.
  // (#1132: the block is now the cap, which FILES with the CRITICAL as an open point.)
  const r = await run([
    "GAP: CRITICAL — the retry cap contradicts the quota rule",
    "GAP: CRITICAL — the retry cap contradicts the quota rule",
  ]);
  assert(
    r.capReason === "unresolved-blocking" && r.filed === true,
    "truncated-but-reviewed (CRITICAL, no verdict) reaches the cap via D3 — not misclassified as unparseable",
  );
}

{
  // INVARIANT: no reply shape reaches filed:true without a parsed review.
  const shapes: { reply: string; parsedReview: boolean }[] = [
    { reply: "VERDICT: READY", parsedReview: true },
    { reply: "GAP: LOW — nit — proposed resolution: fix\nVERDICT: READY", parsedReview: true },
    { reply: "", parsedReview: false },
    { reply: "no structure here at all", parsedReview: false },
    { reply: "### Findings\nplenty of prose, zero markers", parsedReview: false },
  ];
  for (const s of shapes) {
    const r = await run([s.reply, s.reply]);
    if (s.parsedReview) {
      assert(r.filed === true, `parsed review files: ${JSON.stringify(s.reply.slice(0, 30))}`);
    } else {
      assert(
        r.filed === false,
        `INVARIANT: unparsed review NEVER files: ${JSON.stringify(s.reply.slice(0, 30))}`,
      );
    }
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);

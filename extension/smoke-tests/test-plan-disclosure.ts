#!/usr/bin/env bun
/**
 * Disclosure & delivery fixes from the vipune fixture-run verification
 * (2026-09-09). The defect class throughout was "state correct, rendering
 * silent" — so these tests assert the RENDERED text the operator reads,
 * not just result fields.
 *
 *   C1 — a draft-invalid halt on a dryRun must render as NOT FILEABLE with
 *        the FILING STATUS block, and must NOT invite "re-call with dryRun
 *        omitted to file" (the old head did, and the test session read a
 *        rejected placeholder draft as a clean gate pass).
 *   C3 — a failed/timed-out angle surfaces in the result text
 *        (INVESTIGATION STATUS) and in the drafted body, never silently
 *        filtered out.
 *   C4 — writeback routing: the singular "acceptance criterion" (the gate
 *        prompt's own template wording) routes to the AC section; the
 *        heading matched EARLIEST in the resolution text wins; Sub-issues
 *        is writable; hyphenated forms match.
 *   C6 — parseDuplicateRisk ignores the echoed template menu, takes the
 *        LAST real marker, and windows the rationale around it.
 *   C2/C5 — renderPriorContext clips an oversized item to fit instead of
 *        dropping it whole, and the driver orders context-param entries
 *        ahead of vipune snapshots.
 */

import { PRIOR_CONTEXT_CHILD_PROMPT_CAP, renderPriorContext } from "../src/plan-draft.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { gapGateVerifyPrompt } from "../src/plan-gate-prompt.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import { parseDuplicateRisk } from "../src/plan-investigate.ts";
import { registerPlanTool } from "../src/plan-tool.ts";
import { destinationFor } from "../src/plan-writeback.ts";
import {
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  invokePlanToolFull,
  makeJobDeliverer,
  installForgeStub,
  newPlanCache,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

process.env.PI_ENSEMBLE_FORGE = "none";
installOfflineVipuneStub();
installNoPlanCacheStub();

// ---------------------------------------------- C6: duplicate-risk parser

{
  const echoOnly = parseDuplicateRisk(
    "Task restated: Return a short verdict: DUPLICATE_RISK: high|medium|low|none plus 2-3 sentences.",
  );
  assert(
    echoOnly.level === "medium",
    `C6: the echoed template menu is NOT a verdict (got ${echoOnly.level}, absent-marker fallback medium)`,
  );
  const echoPlusReal = parseDuplicateRisk(
    "The task said: DUPLICATE_RISK: high|medium|low|none.\nChecked all issues.\nDUPLICATE_RISK: none — no overlapping open work",
  );
  assert(echoPlusReal.level === "none", "C6: the real verdict wins over the echoed menu");
  const lastWins = parseDuplicateRisk(
    "Initially DUPLICATE_RISK: medium seemed right, but after checking #103:\nDUPLICATE_RISK: high — issue #103 covers this",
  );
  assert(
    lastWins.level === "high",
    "C6: the LAST real marker wins (the verdict line closes the reply)",
  );
  assert(
    lastWins.rationale.includes("issue #103 covers this"),
    "C6: the rationale is windowed around the matched marker, not a blind head-slice",
  );
}

// ------------------------------------------ C2/C5: prior-context clipping

{
  // Non-operator source: "context param" entries are now EXEMPT from this
  // cap (they render whole under their own 12k cap — pinned in
  // test-plan-prior-context.ts); the clip-to-fit machinery is pinned here
  // via the vipune channel it still governs.
  const bigFact = "x".repeat(3000);
  const one = renderPriorContext([{ source: "vipune", fact: bigFact }]);
  assert(one.length <= PRIOR_CONTEXT_CHILD_PROMPT_CAP + 200, "clip: output stays near the cap");
  assert(
    one.includes("x".repeat(500)),
    "clip: an oversized single item KEEPS its head (the old loop dropped it whole)",
  );
  assert(/1 item\(s\) clipped/.test(one), "clip: the marker names the clipped count");

  const first = { source: "vipune", fact: "y".repeat(1950) };
  const second = { source: "vipune", fact: "z".repeat(500) };
  const two = renderPriorContext([first, second]);
  assert(
    /item\(s\) omitted/.test(two) && !two.includes("zzzz"),
    "clip: an item that cannot get a meaningful clip is counted omitted",
  );
}

// --------------------------------------------- C4: writeback destinations

{
  const gap = (resolution: string) => ({
    severity: "CRITICAL" as const,
    description: "d",
    resolution,
    resolutionType: "concrete" as const,
  });
  assert(
    destinationFor(gap("add a sharper acceptance criterion covering the retry path"), "feature")
      ?.heading === "Acceptance criteria",
    "C4: the gate template's SINGULAR 'acceptance criterion' routes to the AC section",
  );
  assert(
    destinationFor(
      gap("sharpen the acceptance criterion and expand the test surface notes"),
      "feature",
    )?.heading === "Acceptance criteria",
    "C4: the heading matched EARLIEST in the text wins (not array order)",
  );
  assert(
    destinationFor(
      gap("sharpen the acceptance criterion and remove the contradictory test surface language"),
      "feature",
    ) === null,
    "edit-verb guard: a resolution containing an edit imperative (remove) never splices",
  );
  assert(
    destinationFor(
      gap("document it under test surface, then revisit the acceptance criteria"),
      "feature",
    )?.heading === "Test surface",
    "C4: ...and the converse order picks Test surface",
  );
  assert(
    destinationFor(gap("split this into a dedicated sub-issue for the migration"), "epic")
      ?.heading === "Sub-issues",
    "C4: Sub-issues is a writable destination for epics",
  );
  assert(
    destinationFor(gap("move the telemetry work out-of-scope"), "feature")?.heading ===
      "Out of scope",
    "C4: hyphenated section names match",
  );
  assert(
    destinationFor(gap("name which of the two caps wins"), "feature") === null,
    "C4: a resolution naming no section still falls to branch 3 (operator-owned)",
  );
  assert(
    /SUPERSEDE/.test(gapGateVerifyPrompt("body", [])),
    "C4: round-2 verification prompt carries the applied-resolutions-supersede instruction",
  );
}

// ------------------------------- pipeline + rendered text (C1, C3, order)

interface Registered {
  name: string;
  execute: (...a: unknown[]) => Promise<unknown>;
}
const tools: Registered[] = [];
// The stub host is a registered-tool recorder plus the shared job deliverer —
// the two members of ExtensionAPI this file actually exercises, so it is typed
// structurally instead of cast through `any`.
registerPlanTool({
  registerTool: (d: Registered) => void tools.push(d),
  // #1044: the tool launches a background job and the job's report is handed
  // to the pi it was registered on — without this the report is WARN'd away.
  ...makeJobDeliverer(),
} as unknown as Parameters<typeof registerPlanTool>[0]);
const tool = tools.find((t) => t.name === "start_plan_driver");

/**
 * #1044: `execute()` now returns a launch notice, and the rendered result the
 * pre-#1044 harness read there is the delivered steer's body. #1541 review:
 * this block no longer keeps its own copy of the invoke — it drives the shared
 * `invokePlanToolFull`, the one place that knows how a launched job's steer is
 * awaited and read. The file still registers its own tool (with a delivery
 * stub) because its dispatch stub varies per block.
 */
async function invoke(params: Record<string, unknown>) {
  return invokePlanToolFull([tool as never], params);
}

function angleItem(kind: string, text: string) {
  return { name: "report_plan_item", arguments: { kind, text, angle: "x" } };
}

let angleMode:
  | "no-ac"
  | "one-failed"
  | "one-degraded"
  | "degraded-retry"
  | "degraded-retry-failed" = "no-ac";
let degradedDispatches = 0;
let reaskOptions: { label?: string; timeoutMs?: number; childBoundMs?: number } | undefined;
setPlanDispatch(((
  _pi: unknown,
  spec: { role: string; prompt: string },
  opts?: { label?: string; timeoutMs?: number; childBoundMs?: number },
) => {
  if (spec.role === "adversarial-developer") {
    return Promise.resolve({
      role: "adversarial-developer",
      ok: true,
      text: "VERDICT: READY",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    });
  }
  if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
    return Promise.resolve({
      role: "explore",
      ok: true,
      text: "DUPLICATE_RISK: none — no overlap",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    });
  }
  if (angleMode === "one-failed" && (opts?.label ?? "").includes("interfaces")) {
    // A timed-out child: dispatch not ok, exit 143, no tool calls.
    return Promise.resolve({
      role: "explore",
      ok: false,
      text: "",
      toolUses: [],
      ms: 1,
      exitCode: 143,
    });
  }
  if (
    (angleMode === "one-degraded" ||
      angleMode === "degraded-retry" ||
      angleMode === "degraded-retry-failed") &&
    (opts?.label ?? "").includes("interfaces")
  ) {
    degradedDispatches++;
    const retry = spec.prompt.includes("DEGRADED ANGLE RE-ASK");
    if (retry) reaskOptions = opts;
    if (angleMode === "degraded-retry" && retry) {
      return Promise.resolve({
        role: "explore",
        ok: true,
        text: "re-ask delivered",
        toolUses: [angleItem("acceptance-criterion", "the re-ask delivered")],
        ms: 1,
        exitCode: 0,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.1, turns: 2 },
      });
    }
    if (angleMode === "degraded-retry-failed" && retry) {
      return Promise.resolve({
        role: "explore",
        ok: false,
        text: "items arrived before the dispatch failed",
        toolUses: [angleItem("acceptance-criterion", "the re-ask delivered before failure")],
        ms: 1,
        exitCode: 1,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.1, turns: 2 },
      });
    }
    return Promise.resolve({
      role: "explore",
      ok: true,
      text: "schema refused",
      toolUses: [{ name: "report_plan_item", arguments: { kind: "not-a-kind", text: "refused" } }],
      ms: 1,
      exitCode: 0,
      usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.42, turns: 9, toolCalls: 17 },
    });
  }
  const toolUses =
    angleMode === "no-ac"
      ? [angleItem("edge-case", "a pitfall")]
      : [angleItem("acceptance-criterion", "the tool registers correctly")];
  return Promise.resolve({
    role: "explore",
    ok: true,
    text: "prose summary",
    toolUses,
    ms: 1,
    exitCode: 0,
  });
}) as never);

{
  // C1: draft-invalid on a dryRun renders NOT FILEABLE + FILING STATUS and
  // never invites filing.
  angleMode = "no-ac";
  const { text, details } = await invoke({
    descriptor: "add a lifecycle hook capture path for extension/src/plan-tool.ts",
    dryRun: true,
  });
  assert(
    (details.filingFailure as { reason?: string })?.reason === "draft-invalid",
    "C1: the halt fired (draft-invalid)",
  );
  assert(
    /NOT FILEABLE AS-IS \(draft-invalid\)/.test(text),
    "C1: the head says NOT FILEABLE, loudly",
  );
  assert(/=== FILING STATUS ===/.test(text), "C1: the FILING STATUS block renders on dryRun");
  assert(/failed deterministic validation/.test(text), "C1: ...and carries the validator's detail");
  assert(
    !text.includes("re-call start_plan_driver with dryRun omitted to file"),
    "C1: the invitation to file a rejected draft is GONE",
  );
}

{
  // C3: a failed angle is disclosed in the result text AND the drafted body.
  angleMode = "one-failed";
  const { text, details } = await invoke({
    descriptor: "add a lifecycle hook capture path for extension/src/plan-tool.ts",
    dryRun: true,
  });
  assert(/=== INVESTIGATION STATUS ===/.test(text), "C3: INVESTIGATION STATUS block renders");
  assert(
    /interfaces-and-contracts: dispatch failed or timed out \(exit 143 — killed at the dispatch bound\)/.test(
      text,
    ),
    "C3: the failed angle is named with its cause",
  );
  assert(
    /NOT investigated; treat this surface as unverified/.test(text),
    "C3: the drafted body itself shows the hole (Technical context line)",
  );
  const failed = details.failedAngles as { name: string }[] | undefined;
  assert(
    details.investigationStatusRendered === true,
    "C3: the structured result still reports the INVESTIGATION STATUS block",
  );
  assert(
    failed === undefined || (failed.length === 1 && failed[0]?.name === "interfaces-and-contracts"),
    "C3: failedAngles carried on details",
  );
}

{
  // A schema-refused reporter call is degraded, not a contributing angle.
  angleMode = "one-degraded";
  degradedDispatches = 0;
  reaskOptions = undefined;
  const previousExploreBound = process.env.PI_ENSEMBLE_EXPLORE_BOUND_MS;
  process.env.PI_ENSEMBLE_EXPLORE_BOUND_MS = "1234";
  try {
    const { text, details } = await invoke({
      descriptor: "add a lifecycle hook capture path for extension/src/plan-tool.ts",
      dryRun: true,
    });
    assert(details.investigationStatusRendered === true, "degraded: INVESTIGATION STATUS renders");
    assert(
      text.includes("interfaces-and-contracts: degraded:") &&
        text.includes("turns=9; toolCalls=17; cost=$0.4200"),
      "degraded: the angle, usage and cost are named on the operator surface",
    );
    assert(degradedDispatches === 2, "degraded: exactly one re-ask is dispatched");
    assert(
      reaskOptions?.timeoutMs === undefined && reaskOptions.childBoundMs === 1234,
      "degraded: the re-ask uses only the caps-aware explore bound, not the 30-minute wall clock",
    );
  } finally {
    if (previousExploreBound === undefined) delete process.env.PI_ENSEMBLE_EXPLORE_BOUND_MS;
    else process.env.PI_ENSEMBLE_EXPLORE_BOUND_MS = previousExploreBound;
  }
}

{
  // A successful re-ask replaces the degraded verdict rather than disclosing it.
  angleMode = "degraded-retry";
  degradedDispatches = 0;
  const r = await runPlanPipeline(
    { registerTool: () => {} } as never,
    { descriptor: "add a lifecycle hook capture path for extension/src/plan-tool.ts", dryRun: true },
    process.cwd(),
  );
  assert(degradedDispatches === 2, "degraded: a successful re-ask is still one-shot");
  assert(r.degradedAngles === undefined, "degraded: delivered re-ask clears the degraded channel");
}

{
  // A failed re-ask never clears the original degraded verdict, even with items.
  angleMode = "degraded-retry-failed";
  degradedDispatches = 0;
  const r = await runPlanPipeline(
    { registerTool: () => {} } as never,
    { descriptor: "add a lifecycle hook capture path for extension/src/plan-tool.ts", dryRun: true },
    process.cwd(),
  );
  assert(degradedDispatches === 2, "degraded: failed dispatch with items is still one re-ask");
  assert(
    r.degradedAngles?.length === 1 && r.degradedAngles[0].turns === 9,
    "degraded: a failed re-ask keeps the original disclosure and usage",
  );
}

{
  // Caps-off fails closed: no second child and no shortened dispatch.
  angleMode = "one-degraded";
  degradedDispatches = 0;
  const previous = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  try {
    const r = await runPlanPipeline(
      { registerTool: () => {} } as never,
      { descriptor: "add a lifecycle hook capture path for extension/src/plan-tool.ts", dryRun: true },
      process.cwd(),
    );
    assert(degradedDispatches === 1, "degraded: caps-off skips the re-ask entirely");
    assert(r.degradedAngles?.length === 1, "degraded: the skipped re-ask leaves the disclosure intact");
  } finally {
    if (previous === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
    else process.env.PI_ENSEMBLE_DISPATCH_CAPS = previous;
  }
}

{
  // C2/C5 ordering: context-param entries come FIRST in priorContext (the
  // clip site's droppable tail is vipune, never the operator).
  angleMode = "one-failed";
  const r = await runPlanPipeline(
    { registerTool: () => {} } as never,
    {
      descriptor: "add a lifecycle hook capture path for extension/src/plan-tool.ts",
      context: "the operator's establishing fact",
      dryRun: true,
    },
    process.cwd(),
  );
  assert(
    r.priorContext[0]?.source === "context param",
    `ordering: context-param entries lead priorContext (got ${r.priorContext[0]?.source})`,
  );
}

{
  // A verbatim confirm replays the reviewed degraded disclosure and its figures.
  angleMode = "one-degraded";
  degradedDispatches = 0;
  const previous = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  try {
    await newPlanCache();
    installForgeStub();
    const descriptor = "add a lifecycle hook capture path for extension/src/plan-tool.ts";
    const dry = await runPlanPipeline(
      { registerTool: () => {} } as never,
      { descriptor, dryRun: true },
      process.cwd(),
    );
    const beforeConfirm = degradedDispatches;
    const confirmed = await runPlanPipeline(
      { registerTool: () => {} } as never,
      { descriptor, reviewedDigest: dry.reviewedDigest },
      process.cwd(),
    );
    assert(
      confirmed.degradedAngles?.[0]?.name === "interfaces-and-contracts" &&
        confirmed.degradedAngles[0].turns === 9,
      "cache-replayed confirm carries the degraded angle and usage",
    );
    assert(
      renderPlanResult(confirmed, false).includes("interfaces-and-contracts: degraded:"),
      "cache-replayed confirm renders the degraded INVESTIGATION STATUS line",
    );
    assert(degradedDispatches === beforeConfirm, "verbatim confirm does not re-dispatch the angle");
  } finally {
    await teardownPlanCache();
    installNoPlanCacheStub();
    if (previous === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
    else process.env.PI_ENSEMBLE_DISPATCH_CAPS = previous;
  }
}

setPlanDispatch(null);
// The reader tests `=== "none"`, so an empty string is NOT absent here — the
// property itself must go, as in every other smoke test that clears this one.
// biome-ignore lint/performance/noDelete: see the line above.
delete process.env.PI_ENSEMBLE_FORGE;

console.log(`\nexit ${exit}`);
process.exit(exit);

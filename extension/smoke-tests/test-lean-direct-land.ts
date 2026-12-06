#!/usr/bin/env bun
import type { HandlerCtx } from "../src/lean/engine.ts";
import type { LandDeps, MergeCall } from "../src/lean/land-deps.ts";
import { landOutcome } from "../src/lean/land.ts";
/**
 * test-lean-direct-land — a CERTIFIED direct head lands, behind `PI_ENSEMBLE_LEAN_DIRECT_LAND=1`
 * (off by default). Red until the switch and the direct-route landing exist.
 *
 * A real direct step, a real proof review and the real shadow certificate, from
 * `lib/lean-direct-certificate-run-rig.ts`; only the children are stubbed. The forge is a
 * recorder, so `merged` is asserted on the merge call that would have gone to the forge.
 *
 * The four conditions, one false at a time:
 *  (1) the direct gate is green;
 *  (2) the proof review completed with no proven regression and no unproven HIGH/CRITICAL finding;
 *  (3) CI is green (read here as the forge's own check evidence at land time);
 *  (4) the merge grant holds.
 *
 *  (L1) switch on, all four true -> `review` routes to `ci`, and `landOutcome` merges the certified
 *       head, pinned to it and read back;
 *  (L2) switch on, one condition false per row -> no merge, and the refusal names the cause;
 *  (L3) switch off, all four true -> `review` hands back and nothing merges (today's behaviour).
 */
import { next } from "../src/lean/machine.ts";
import type { Outcome, Step } from "../src/lean/state.ts";
import type { MergeEvidence } from "../src/work-driver-merge-evidence.ts";
import { A, DONE, G, gated, run } from "./lib/lean-direct-certificate-run-rig.ts";
import { A_FINDING, G_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_LAND";

interface Land {
  outcome?: Outcome;
  calls: MergeCall[];
  routed?: string;
  head: string;
}

type Case = NonNullable<Parameters<typeof run>[0]>;
type RigCtx = Parameters<NonNullable<Case["onCtx"]>>[0];

/** Ask the review the way the engine does, then land the head the forge reports. */
async function drive(
  c: Case,
  opts: { failing?: string[]; autoMerge?: boolean } = {},
): Promise<Land> {
  let captured: RigCtx | undefined;
  const r = await run({
    ...c,
    onCtx: (ctx) => {
      captured = ctx;
      (c.onCtx ?? gated())(ctx);
    },
  });
  if (captured === undefined) throw new Error("the rig handed no context");
  const ctx = captured;
  const direct = ctx.steps.find((s) => s.state === "direct")?.outcome?.directHead;
  const head = typeof direct === "string" ? direct : "";
  const review: Step = { key: "7:review:0", state: "review", startedAt: 3, outcome: r.outcome };
  const steps = [...ctx.steps, review];
  const routed = next({ ...ctx.run, state: "review", steps, counters: { ...ctx.run.counters } }, {
    kind: String(r.outcome?.kind),
  } as Outcome).state;

  const calls: MergeCall[] = [];
  const ev: MergeEvidence = {
    ok: true,
    failing: opts.failing ?? [],
    inconclusive: [],
    baseBranch: "main",
    crossRepository: false,
    headOid: head,
    mergeStateStatus: "CLEAN",
  } as MergeEvidence;
  const deps = {
    evidence: async () => ev,
    openPr: async () => 42,
    merge: async (_repo: string, call: MergeCall) => {
      calls.push(call);
    },
    stateAfter: async () => "MERGED",
    checkAuthor: async () => ({ ok: true }),
    toDraft: async () => {},
    judge: () => () => Promise.reject(new Error("no policy judge in this row")),
    changedPaths: async () => ({ ok: true, paths: ["feature.ts"], mainline: "main" }),
    loadConfig: async () => ({ autoMerge: opts.autoMerge !== false }),
  } as unknown as LandDeps;
  const outcome = await landOutcome({ ...ctx, steps } as unknown as HandlerCtx, deps).catch(
    (err: unknown) => ({ kind: "threw", reason: String(err) }),
  );
  return { outcome, calls, routed, head };
}

const landedAs = (r: Land) =>
  r.outcome?.kind === "merged" &&
  r.calls.length === 1 &&
  r.calls[0]?.headOid === r.head &&
  r.calls[0]?.method === "squash";

// (L1) every condition true, switch on.
process.env[SWITCH] = "1";
{
  const r = await drive({});
  assert(
    r.routed === "ci",
    `(L1) a clean direct review routes to ci with the switch on (${String(r.routed)})`,
  );
  assert(
    landedAs(r),
    `(L1) the certified head is merged, pinned and squashed (${JSON.stringify(r.outcome)}, calls=${r.calls.length})`,
  );
}

// (L2) one condition false per row, switch on: no merge, and the refusal names the cause.
const refusals: [string, Parameters<typeof drive>[0], Parameters<typeof drive>[1], string][] = [
  ["(1) direct gate red", { onCtx: gated({ verdict: "red", reason: "red" }) }, {}, "gate-red"],
  [
    "(2) unproven HIGH",
    { checks: G, findings: G_FINDING.replace("LOW", "HIGH") },
    {},
    "unproven-high-critical",
  ],
  [
    "(2) proven regression",
    { checks: A, findings: A_FINDING, fix: false },
    {},
    "finding-remaining",
  ],
  ["(3) CI red", {}, { failing: ["build"] }, "checks failing"],
  ["(4) merge grant off", {}, { autoMerge: false }, "autoMerge"],
];
for (const [name, c, opts, cause] of refusals) {
  const r = await drive(c, opts);
  const reason = r.outcome?.reason ?? "";
  assert(r.calls.length === 0, `(L2) ${name}: no merge was attempted`);
  assert(
    r.outcome?.kind === "refused" && reason.includes(cause),
    `(L2) ${name}: refused, naming ${cause} (${reason})`,
  );
}

// (L3) switch off: today's behaviour, a draft handed back, nothing merged.
delete process.env[SWITCH];
{
  const r = await drive({});
  assert(
    r.routed === "handback",
    `(L3) switch off: a clean direct review hands back (${String(r.routed)})`,
  );
  assert(r.calls.length === 0, "(L3) switch off: nothing merges");
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-land");

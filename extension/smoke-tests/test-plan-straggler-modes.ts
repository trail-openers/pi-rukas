#!/usr/bin/env bun
/** End-to-end straggler-cut rows for interactive and headless plan modes. */

import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPlanPipeline } from "../src/plan-driver.ts";
import type { RegisteredPlanTool } from "../src/plan-tool.ts";
import { registerPlanTool } from "../src/plan-tool.ts";
import { PLAN_CUT_SHORT_FAILURE } from "../src/plan-findings.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";
import {
  DESC as BASE_DESC,
  FILING_ROOT,
  forgeStub,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  makeJobDeliverer,
  invokePlanToolFull,
  setPlanDispatch,
} from "./plan-test-stubs.ts";

const DESC = `${BASE_DESC} in extension/src/plan-tool.ts`;
const { assert, state } = makeAssert();
process.env.PI_ENSEMBLE_FORGE = "none";
process.env.PI_ENSEMBLE_PLAN_CACHE = "0";
process.env.PI_ENSEMBLE_PLAN_STRAGGLER_GRACE_MS = "10";
installNoPlanCacheStub();
installOfflineVipuneStub();
installForgeStub();

let mode: "mixed" | "all" = "mixed";
const VALID = [
  "acceptance-criterion",
  "test-surface-item",
  "edge-case",
  "sub-issue",
  "reference",
  "out-of-scope",
].map((kind) => ({
  name: "report_plan_item",
  arguments: { kind, text: `delivered ${kind}`, angle: "x" },
}));

setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }, opts?: { signal?: AbortSignal }) => {
  const base = { ok: true, toolUses: [], ms: 1, exitCode: 0, role: "explore", text: "prose" };
  if (spec.role === "adversarial-developer") {
    return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
  }
  if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
    return Promise.resolve({ ...base, text: "DUPLICATE_RISK: none" });
  }
  const angle = /INVESTIGATION \(angle: ([^,]+),/.exec(spec.prompt)?.[1];
  if (mode === "all" || (mode === "mixed" && angle === "test-surface")) {
    return new Promise((resolve) => {
      const finish = () =>
        resolve({ ...base, ok: false, toolUses: [], exitCode: 137, killCause: "abort" });
      if (opts?.signal?.aborted) finish();
      else opts?.signal?.addEventListener("abort", finish, { once: true });
    });
  }
  return Promise.resolve({ ...base, toolUses: VALID });
}) as never);

const tools: RegisteredPlanTool[] = [];
const fakePi = {
  registerTool(def: RegisteredPlanTool) {
    tools.push(def);
  },
  ...makeJobDeliverer(),
};
registerPlanTool(fakePi as never);

async function interactive() {
  return invokePlanToolFull(tools, { descriptor: DESC, dryRun: true });
}

{
  forgeStub.created.length = 0;
  const result = await runPlanPipeline({} as never, { descriptor: DESC, dryRun: true }, process.cwd());
  assert(
    result.failedAngles?.length === 1 &&
      result.failedAngles[0]?.detail.includes(PLAN_CUT_SHORT_FAILURE) === true,
    "direct pipeline carries the cut in failedAngles",
  );
  assert(
    result.spec.includes("test-surface") &&
      result.spec.includes("elapsed") &&
      result.spec.includes("grace") &&
      result.spec.includes("extension") &&
      result.spec.includes("NOT investigated"),
    `the drafted body discloses the cut angle and its timing (failure=${String(result.filingFailure?.reason)})`,
  );
  assert(result.filed === false && forgeStub.created.length === 0, "the dry run files nothing");
}

{
  const result = await interactive();
  assert(
    result.text.includes("=== INVESTIGATION STATUS ===") &&
      result.text.includes("test-surface") &&
      result.text.includes(PLAN_CUT_SHORT_FAILURE),
    "invokePlanToolFull renders the cut in INVESTIGATION STATUS",
  );
  assert(
    result.text.includes("elapsed") && result.text.includes("grace") && result.text.includes("extension"),
    "the interactive report includes elapsed, grace and extension",
  );
}

{
  mode = "all";
  forgeStub.created.length = 0;
  const result = await interactive();
  const failure = result.details.filingFailure as { reason?: string } | undefined;
  assert(
    failure?.reason === "skipped-all-angles-failed" && result.details.filed === false,
    "invokePlanToolFull all-cut uses the existing fail-closed halt",
  );
  assert(forgeStub.created.length === 0, "the interactive all-cut files nothing");
}

{
  mode = "mixed";
  forgeStub.created.length = 0;
  const result = await runVerb("plan", [DESC, "--dry-run", "--json"], await FILING_ROOT);
  assert(result.code === 0 && result.doc.status === "dry-run", "headless one cut exits 0");
  assert(
    String(result.doc.spec).includes(PLAN_CUT_SHORT_FAILURE) &&
      String(result.doc.spec).includes("test-surface"),
    "headless one-shot JSON carries the cut disclosure",
  );
}

{
  mode = "all";
  forgeStub.created.length = 0;
  const result = await runVerb("plan", [DESC, "--dry-run", "--json"], await FILING_ROOT);
  assert(result.code === 40 && result.doc.status === "failed", "headless all-cut exits 40 failed");
  assert(result.doc.filed === false && forgeStub.created.length === 0, "headless all-cut files nothing");
  assert(
    (result.doc.failure as { reason?: string } | undefined)?.reason === "skipped-all-angles-failed",
    "headless all-cut carries the existing failure reason",
  );
}

{
  const dir = await mkdtemp(path.join(os.tmpdir(), "plan-straggler-turns-"));
  process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = dir;
  mode = "mixed";
  const started = await runVerb("plan", [DESC, "--start", "--json"], await FILING_ROOT);
  const id = (started.doc.session as { id?: string } | undefined)?.id ?? "";
  assert(started.code === 12 && id !== "", "headless --start shows a mixed-cut plan");
  assert(String(started.doc.spec).includes(PLAN_CUT_SHORT_FAILURE), "--start discloses the cut");

  mode = "all";
  const answer = path.join(dir, "answer.md");
  await writeFile(answer, "please investigate the remaining surface");
  const resumed = await runVerb(
    "plan",
    ["--resume", id, "--answer", answer, "--json"],
    await FILING_ROOT,
  );
  assert(resumed.code === 40 && resumed.doc.status === "failed", "headless --resume all-cut exits 40");
  assert(resumed.doc.filed === false, "the resumed all-cut files nothing");
}

setPlanDispatch(null);
delete process.env.PI_ENSEMBLE_PLAN_SESSION_DIR;
console.log(`\n${state.exit === 0 ? "PASS" : "FAIL"} test-plan-straggler-modes`);
process.exit(state.exit);

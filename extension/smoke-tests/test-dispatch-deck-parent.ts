#!/usr/bin/env bun
/**
 * Executed evidence for the deck's optional parent link.
 *
 * The dispatch stub deliberately calls the REAL dispatchCore: startJob
 * registers the child row synchronously, before the offline spawn guard
 * rejects the child. The stub observes that row immediately, then returns a
 * fabricated successful research result so the pipeline can reach every
 * child-population tier without doing any real I/O.
 */

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildAgentListLines } from "../src/agent-list.ts";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import * as dispatchDeck from "../src/dispatch-deck.ts";
import type { DeckEntry } from "../src/dispatch-deck.ts";
import { registerDispatchPeekTool } from "../src/dispatch-peek.ts";
import { dispatchCore } from "../src/dispatch.ts";
import { runResearchPipeline, setResearchDispatch } from "../src/research-driver.ts";
import type { ResearchDeps } from "../src/research-driver.ts";
import type { ResearchResult, ResearchTier } from "../src/research-types.ts";
import type { DispatchResult } from "../src/types.ts";
import { setupSpawnGuard } from "./test-helpers.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

setupSpawnGuard();
Reflect.deleteProperty(process.env, "PI_ENSEMBLE_QUIET_STATUS");
process.env.PI_ENSEMBLE_RESEARCH_FALLBACK = "0";

const host = {
  sendUserMessage: () => {},
  registerTool: () => {},
} as never;

const deps: ResearchDeps = {
  execFn: async (cmd) => ({
    stdout: cmd.startsWith("git rev-parse") ? "feedbeef\n" : "",
    stderr: "",
  }),
  fetchFn: async () => ({ status: 200 }),
  vipuneSearchFn: async () => ({ kind: "hits", hits: [] }),
  memoryWriteFn: async () => ({ outcome: "written", id: "parent-link-test" }),
  statFn: async () => ({}),
};

const observed = new Map<string, DeckEntry>();
const snapshotSizes: number[] = [];
let failPrimary = false;

function claimCall() {
  return {
    name: "report_research_claim",
    arguments: {
      kind: "finding",
      text: "a verified parent-link claim",
      source: "https://example.test/live",
      sourceKind: "url",
      confidence: "high",
      staleness: "stable",
    },
  };
}

function fabricatedResult(spec: { role: string }, label: string | undefined): DispatchResult {
  if (label === "research-entailment") {
    return {
      role: spec.role,
      ok: true,
      text: "CLAIM-SUPPORT: 1 — full",
      toolUses: [claimCall()],
      ms: 1,
      exitCode: 0,
    };
  }
  if (label === "research-memo-synthesis") {
    return {
      role: spec.role,
      ok: true,
      text: "RECOMMENDATION:\nAdopt with conditions.\n\nCOMPARISON:\n| option | score |\n|---|---|\n| candidate | 1 |",
      toolUses: [claimCall()],
      ms: 1,
      exitCode: 0,
    };
  }
  return {
    role: spec.role,
    ok: true,
    text: "research summary",
    toolUses: [claimCall()],
    ms: 1,
    exitCode: 0,
  };
}

setResearchDispatch(async (pi, spec, opts) => {
  // This is the executed-evidence hop: do not replace it with startJob or a
  // fabricated deck row, or the dispatchCore opts forwarding is not tested.
  const completion = dispatchCore(pi, spec, opts);
  const snapshot = dispatchDeck.snapshot();
  snapshotSizes.push(snapshot.length);
  for (const row of snapshot) {
    if (row.label !== "research-driver") observed.set(row.key, row);
  }
  // The guard rejects the real child after its row has registered. Consume
  // that rejection, but give the research pipeline a successful child result.
  await completion.catch(() => undefined);
  const label = opts?.label;
  const wigolo = spec.prompt.includes("WIGOLO CLI");
  if (failPrimary && label === "research-web-current" && !wigolo) {
    failPrimary = false;
    return {
      role: spec.role,
      ok: true,
      text: "parallel failed\nparallel-outcome: credit-exhausted",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    };
  }
  return fabricatedResult(spec, label);
});

async function freshRepo(): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "deck-parent-"));
  await fs.mkdir(path.join(tmp, ".git"), { recursive: true });
  return tmp;
}

async function runPipelineJob(
  tier: ResearchTier,
  repoRoot: string,
  expectedLabels: string[],
): Promise<DeckEntry[]> {
  observed.clear();
  snapshotSizes.length = 0;
  dispatchDeck.reset();
  clearJobsForTesting();
  let result: ResearchResult | undefined;
  const parent = startJob(host, {
    label: "research-driver",
    role: "research-driver",
    ownerKind: "driver",
    work: async (signal, hooks) => {
      result = await runResearchPipeline(
        host,
        { topic: `parent link ${tier}`, tier },
        repoRoot,
        deps,
        { signal, parentKey: hooks.jobId },
      );
      return {
        role: "research-driver",
        ok: !result.cancelled,
        text: "research finished",
        toolUses: [],
        ms: 0,
        exitCode: result.cancelled ? 143 : 0,
      };
    },
  });
  const initial = dispatchDeck.snapshot();
  assert(
    initial.some((entry) => entry.key === parent.jobId),
    `${tier}: the real parent job registers a non-quiet deck row`,
  );
  await parent.completion;
  const children = [...observed.values()];
  assert(result?.halt === undefined, `${tier}: the fabricated claims pass the research halt`);
  assert(children.length > 0, `${tier}: child rows were observed mid-flight`);
  assert(
    snapshotSizes.length > 0 && snapshotSizes.every((n) => n > 0),
    `${tier}: snapshots are non-empty`,
  );
  for (const child of children) {
    assert(child.parentKey === parent.jobId, `${tier}: ${child.label} records the parent job id`);
    assert(child.batchKey === undefined, `${tier}: ${child.label} has no batch key`);
  }
  for (const label of expectedLabels) {
    assert(
      children.some((child) => child.label === label),
      `${tier}: observes ${label}`,
    );
  }
  return children;
}

const tmp = await freshRepo();
try {
  await runPipelineJob("standard", tmp, ["research-web-current", "research-docs-depth"]);
  await runPipelineJob("deep", tmp, [
    "research-web-current",
    "research-docs-depth",
    "research-entailment",
  ]);
  await runPipelineJob("adoption", tmp, [
    "research-adoption-signal",
    "research-adoption-altern",
    "research-adoption-fit",
    "research-memo-synthesis",
  ]);

  // The fallback leg shares the angle context, so it must carry the same link.
  process.env.PI_ENSEMBLE_RESEARCH_FALLBACK = "1";
  failPrimary = true;
  const fallbackChildren = await runPipelineJob("quick", tmp, ["research-web-current"]);
  assert(
    fallbackChildren.filter((child) => child.label === "research-web-current").length === 2,
    "fallback: both the primary and wigolo child rows are observed",
  );
  process.env.PI_ENSEMBLE_RESEARCH_FALLBACK = "0";

  // The existing four-argument pipeline call (used by headless research) has
  // no parent id. It must omit the optional field, not invent one.
  observed.clear();
  snapshotSizes.length = 0;
  dispatchDeck.reset();
  clearJobsForTesting();
  const headlessResult = await runResearchPipeline(
    host,
    { topic: "headless parent absent", tier: "quick" },
    tmp,
    deps,
  );
  const headlessChildren = [...observed.values()];
  assert(headlessResult.halt === undefined, "headless-shaped call completes with stubbed deps");
  assert(headlessChildren.length > 0, "headless-shaped call observes its child row");
  for (const child of headlessChildren) {
    assert(
      child.parentKey === undefined && child.parentKey !== child.key && !("parentKey" in child),
      "headless-shaped call leaves parentKey absent",
    );
  }

  // The new metadata is not a rendering or dispatch_peek field.
  dispatchDeck.reset();
  dispatchDeck.startEntry("parent-projection", {
    label: "child",
    role: "explore",
    parentKey: "parent-job",
  });
  const withParent = dispatchDeck.snapshot();
  const withoutParent = withParent.map((entry) => {
    const copy = { ...entry } as DeckEntry & { parentKey?: string };
    copy.parentKey = undefined;
    return copy;
  });
  const now = Date.now();
  assert(
    JSON.stringify(buildAgentListLines(withParent, 80, now)) ===
      JSON.stringify(buildAgentListLines(withoutParent, 80, now)),
    "agent-list projection is byte-identical with and without parentKey",
  );

  let peekTool:
    | {
        execute: (id: string, raw: { jobId?: string }) => Promise<{ details?: unknown }>;
      }
    | undefined;
  registerDispatchPeekTool({
    registerTool: (tool: typeof peekTool) => {
      peekTool = tool;
    },
  } as never);
  const peekResult = await peekTool?.execute("peek", { jobId: "parent-projection" });
  const peekEntries = (
    peekResult?.details as { entries?: Array<Record<string, unknown>> } | undefined
  )?.entries;
  const peekEntry = peekEntries?.[0];
  assert(
    peekEntries?.length === 1 && peekEntry !== undefined && !("parentKey" in peekEntry),
    "dispatch_peek serialise does not expose parentKey",
  );
} finally {
  setResearchDispatch(null);
  dispatchDeck.reset();
  clearJobsForTesting();
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_QUIET_STATUS");
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_RESEARCH_FALLBACK");
  await fs.rm(tmp, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

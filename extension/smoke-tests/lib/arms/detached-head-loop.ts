#!/usr/bin/env bun
/** End-to-end detached-head tool-path arm, run by the detached-head test. */

import { mock } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";
import {
  BRANCH,
  detachedWorktree,
  guard,
  ledgerFile,
  recordPassingLens,
  setupRepo,
  sh,
} from "../adversarial-ledger-harness.ts";
import { readLedgerFile } from "../../../src/review-ledger.ts";

mock.module(new URL("../../../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-detached-head",
  spawnSpecialist: async (spec: { role: string }) => ({
    role: spec.role,
    ok: true,
    text: "VERDICT: APPROVED\n\nlooks good",
    toolUses: [],
    ms: 1,
    exitCode: 0,
  }),
}));

const deckSurface = await import("../../../src/dispatch-deck.ts");
mock.module(new URL("../../../src/dispatch-deck.ts", import.meta.url).href, () => ({
  ...deckSurface,
  startEntry: () => {},
  updateEntry: () => {},
  clearEntry: () => {},
  startBatchEntry: () => {},
  updateBatchProgress: () => {},
  clearBatchEntry: () => {},
}));
const registrySurface = await import("../../../src/async-jobs-registry.ts");
mock.module(new URL("../../../src/async-jobs-registry.ts", import.meta.url).href, () => ({
  ...registrySurface,
  childHandles: new Map(),
  registerChildHandle: () => {},
  setOrchestratorActiveChild: () => {},
  markOrchestrator: () => {},
}));

const { runAdversarialLoop } = await import("../../../src/adversarial.ts");

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const fixture = setupRepo();
const detached = detachedWorktree(fixture, fixture.tip);
sh(fixture.dir, "commit", "--allow-empty", "-qm", "Consolidated at handoff");
const tip = sh(fixture.dir, "rev-parse", "HEAD");
sh(fixture.dir, "push", "-q", "origin", BRANCH);
const file = ledgerFile(detached);
process.env.PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE = "";
process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE = file;
process.env.PI_ENSEMBLE_FORGE = "github";
const priorCwd = process.cwd();

try {
  process.chdir(detached);
  await recordPassingLens(detached);
  const result = await runAdversarialLoop(
    {
      context: "detached-head",
      workCwd: detached,
      base: fixture.mergeBase,
      head: BRANCH,
      reportOnly: true,
      reportVerdict: "terminal",
      toolPath: "adversarial-loop-tool",
    },
    new AbortController().signal,
    "job-detached-head",
    async () => ({
      ok: true as const,
      diff: "diff --git a/a.txt b/a.txt\n+a\n",
    }),
  );
  assert(result.ok === true, `loop completes with a non-empty range diff (${result.text})`);

  let row: ReturnType<typeof readLedgerFile>["entries"][number] | undefined;
  const deadline = Date.now() + 20_000;
  while (!row && Date.now() < deadline) {
    row = readLedgerFile(file).entries.find((entry) => entry.rowNonce === "job-detached-head");
    if (!row) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert(row?.passed === true, `loop writes a passing row (row=${JSON.stringify(row)})`);
  assert(row?.reviewedHead === tip, "loop row binds the consolidated branch tip");
  const merged = await guard(detached, { comments: [] });
  assert(merged.block === false, `loop row passes the real guard (${merged.reason})`);
} finally {
  process.chdir(priorCwd);
  rmSync(path.dirname(fixture.dir), { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);

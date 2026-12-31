// ---------------------------------------------------------------------------
// #1043 cache tests — the fixtures shared by test-plan-confirm-reviewed.ts and
// test-plan-investigation-cache.ts (formerly copied into both).
//
// Split out of plan-test-stubs.ts at the 500-line cap (#1044). It is NOT
// standalone: the seams it installs (dispatch, git-state, forge) live in the
// stubs module, so it imports them rather than redeclaring them. Consumers keep
// importing from plan-test-stubs.ts, which re-exports this file.
// ---------------------------------------------------------------------------

import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { setPlanGitStateFn } from "../src/plan-investigation-cache.ts";
import type { PlanDriverInput, PlanResult } from "../src/plan-types.ts";
import { forgeStub, gatePrompts } from "./plan-test-stubs.ts";

export const DUP_NONE = "DUPLICATE_RISK: none — no overlapping open work";

export const DESC = "add a start_plan_driver tool for the plan pipeline in extension";
/**
 * The project root a plan test runs from: THE REAL CHECKOUT, `process.cwd()`.
 *
 * It must stay a real git working tree. The cache canary in
 * test-plan-investigation-cache.ts calls the real (unstubbed) git-state lookup with
 * it, and that lookup is `git -C <repoRoot> rev-parse --path-format=absolute
 * --git-common-dir` — under a temp directory it answers nothing and the run has no
 * cache at all. test-plan-source-lineage.ts keys its cache lineage the same way.
 * Anything that reads git state takes THIS; a test that only needs a path prefix
 * for a filing's artefacts takes {@link FILING_ROOT}.
 */
export const REPO = process.cwd();
/**
 * Where a stubbed filing writes its artefacts: a TEMPORARY directory, never the
 * checkout.
 *
 * A filing writes its kept spec and its claim marker under
 * `<repoRoot>/.pi/work-state/plan-dropped/plan-kept/…` BEFORE it touches the forge,
 * so a fixture rooted at the checkout leaves a `.pi/` tree in the developer's own
 * working tree (and in a driver-assigned worktree) as a side effect of running a
 * test — untracked, and enough on its own to make `git status --porcelain` dirty
 * for the next cycle. Nothing a filing test asserts depends on the directory being
 * a repository: it is a path prefix the report names. Every consumer that hands a
 * root to `fileIssue` / `runPlanPipeline` for a FILING takes this constant
 * (test-plan-provenance, test-plan-body-budget, test-plan-pi-spec-filing).
 */
export const FILING_ROOT: Promise<string> = mkdtemp(
  path.join(os.tmpdir(), "pi-rukas-plan-filing-"),
);
export const GAP_HIGH =
  "GAP: HIGH — the spec omits the rollback path — proposed resolution: add a rollback section\nVERDICT: READY";
export const GAP_CRITICAL =
  "GAP: CRITICAL the spec commits to both a retry cap of 3 and an infinite retry — proposed resolution: name which wins\nVERDICT: NEEDS_ITERATION";

/** Dispatches seen by the counting stub: explore (duplicate-risk + angles) and gate. */
export const log = { explore: 0, gate: 0 };

/**
 * Counting dispatch for the pipeline and cache tests. `gateReply` is one reply or
 * one per gate round (the last repeats); `dupReply` is the duplicate-risk verdict.
 */
export function installCountingDispatch(
  gateReply: string | string[],
  dupReply = DUP_NONE,
  model?: string,
): void {
  const replies = Array.isArray(gateReply) ? gateReply : [gateReply];
  log.explore = 0;
  log.gate = 0;
  gatePrompts.length = 0;
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = {
      ok: true,
      toolUses: [],
      ms: 1,
      exitCode: 0,
      ...(model ? { reportedModel: model } : {}),
    };
    if (spec.role === "adversarial-developer") {
      gatePrompts.push(spec.prompt);
      const text = replies[Math.min(log.gate, replies.length - 1)] ?? "";
      log.gate++;
      return Promise.resolve({ ...base, role: spec.role, text });
    }
    log.explore++;
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({ ...base, role: "explore", text: dupReply });
    }
    return Promise.resolve({
      ...base,
      role: "explore",
      text: "summary prose",
      toolUses: [
        {
          name: "report_plan_item",
          arguments: { kind: "acceptance-criterion", text: "the tool registers", angle: "x" },
        },
      ],
    });
  }) as never);
}

/**
 * A dispatch stub whose angles emit `perKind` oversized items per kind — the
 * shape that overflows stage 0's render budget and fits stage 1's (the
 * compaction case, same fixture as test-plan-body-budget).
 */
export function installOverflowDispatch(itemText: string, perKind = 20): void {
  const kinds = [
    "acceptance-criterion",
    "test-surface-item",
    "edge-case",
    "reference",
    "out-of-scope",
  ];
  const toolUses = kinds.flatMap((kind) =>
    Array.from({ length: perKind }, (_, i) => ({
      name: "report_plan_item",
      arguments: { kind, text: `${kind}-${i}: ${itemText}`, angle: "x" },
    })),
  );
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({
        role: spec.role,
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
        text: DUP_NONE,
        toolUses: [],
        ms: 1,
        exitCode: 0,
      });
    }
    return Promise.resolve({
      role: "explore",
      ok: true,
      text: "prose summary",
      toolUses,
      ms: 1,
      exitCode: 0,
    });
  }) as never);
}

export async function pipeline(input: Partial<PlanDriverInput> = {}): Promise<PlanResult> {
  // The root reaches the filing seam, so it is the temp {@link FILING_ROOT}; the
  // git state the cache keys on comes from the stub, never from this directory.
  return runPlanPipeline({} as never, { descriptor: DESC, ...input }, await FILING_ROOT);
}

/** The per-test cache: its directory and the HEAD the git-state stub reports. */
export const cacheState = { dir: "", keySha: "a".repeat(40) };
const tmpCacheDirs: string[] = [];

/** A fresh cache directory and HEAD, with the git-state stub pointing at them. */
export async function newPlanCache(prefix = "plan-cache-"): Promise<void> {
  cacheState.dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tmpCacheDirs.push(cacheState.dir);
  cacheState.keySha = "a".repeat(40);
  setPlanGitStateFn(async () => ({ keySha: cacheState.keySha, cacheDir: cacheState.dir }));
  forgeStub.created.length = 0;
  forgeStub.mode = "ok";
  // #1377: reset to the pre-#1377 stub shape so a test that does not pass
  // labels never sees a label read, and one that does must opt in explicitly.
  forgeStub.existing = null;
  forgeStub.truncated = false;
  forgeStub.labelListCalls = 0;
}

/** Reset the seams and remove every cache directory a test created. */
export async function teardownPlanCache(): Promise<void> {
  setPlanGitStateFn(null);
  setPlanDispatch(null);
  for (const d of tmpCacheDirs) await rm(d, { recursive: true, force: true });
  await rm(await FILING_ROOT, { recursive: true, force: true });
}

/** The lineage entry files (`*.json`) in the current cache directory. */
export async function cacheFiles(): Promise<string[]> {
  try {
    return (await readdir(cacheState.dir)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
}

export type RawCacheEntry = {
  createdAt: number;
  barrier: Record<string, unknown>;
  reviewed?: Record<string, unknown>;
};

/** Rewrite the current cache's first entry through `fn` (simulates a stale or hand-edited file). */
export async function mutateEntry(fn: (e: RawCacheEntry) => void): Promise<void> {
  const [f] = await cacheFiles();
  const p = path.join(cacheState.dir, f ?? "");
  const e = JSON.parse(await readFile(p, "utf8")) as RawCacheEntry;
  fn(e);
  await writeFile(p, JSON.stringify(e));
}

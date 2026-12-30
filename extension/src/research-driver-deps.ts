/**
 * research-driver-deps — injectable dispatch and side-effect seams for /research.
 *
 * Extracted from research-driver.ts at the file-size cap. The driver owns the
 * pipeline; this module owns the dispatch override and default dependencies.
 */
import path from "node:path";
import { dispatchCore } from "./dispatch.ts";
import { execp } from "./exec.ts";
import { SRC_DIR } from "./extension-dir.ts";
import { PLAN_DISPATCH_TIMEOUT_MS } from "./plan-investigate.ts";
import type { writeResearchMemory } from "./research-memory.ts";
import type { FetchLike } from "./research-verify.ts";
import type { vipuneSearch } from "./vipune.ts";
import type { ExecFn } from "./worktree.ts";

export const defaultExec: ExecFn = async (cmd, opts) => {
  const { stdout, stderr } = await execp(cmd, { cwd: opts?.cwd, timeout: opts?.timeout ?? 15_000 });
  return { stdout: String(stdout), stderr: String(stderr) };
};

/** Same bound as the plan children — single source of the 30-min number. */
export const RESEARCH_DISPATCH_TIMEOUT_MS = PLAN_DISPATCH_TIMEOUT_MS;

/** Companion-extension path (report_research_claim), plan-reporter pattern. */
export const RESEARCH_REPORTER_PATH = path.join(SRC_DIR, "research-reporter.ts");
export const RESEARCH_EXTRA_ARGS: string[] = ["--no-skills", "--extension", RESEARCH_REPORTER_PATH];

/** The dispatch seam, injectable for the smoke tests (setPlanDispatch pattern). */
export type ResearchDispatchFn = typeof dispatchCore;

let _dispatchOverride: ResearchDispatchFn | null = null;

/** Set a dispatch stub for the next run (tests). Pass `null` to clear. */
export function setResearchDispatch(fn: ResearchDispatchFn | null): void {
  _dispatchOverride = fn;
}

/** The current dispatch seam, including a test override when one is set. */
export function getResearchDispatch(): ResearchDispatchFn {
  return _dispatchOverride ?? dispatchCore;
}

/**
 * Injectable side-effect seams (the FsOps-style DI the smoke tests need to
 * run offline: no git, no HTTP, no vipune binary). Production passes none.
 */
export interface ResearchDeps {
  execFn?: ExecFn;
  fetchFn?: FetchLike;
  vipuneSearchFn?: typeof vipuneSearch;
  memoryWriteFn?: typeof writeResearchMemory;
  /**
   * #893 — the pre-spawn stat of the reporter extension path, injectable
   * for the offline tests (mirrors execFn/fetchFn). Rejecting it makes
   * every angle fail with the named "reporter extension missing" error
   * before any dispatch happens.
   */
  statFn?: (p: string) => Promise<unknown>;
}

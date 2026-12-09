/**
 * Job-state registry for async dispatch jobs — the module-level `jobs` and
 * `childHandles` maps plus the orchestrator active-child helpers that
 * dispatch_peek / dispatch_steer use to resolve a jobId to live state.
 */
import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import { registerKeyedChild } from "./spawn-kill.ts";
import { traceWarn } from "./trace.ts";
import { liveCycleIssues } from "./work-driver-registry.ts";

export type JobKind = "single" | "batch-member" | "batch-orchestrator";

export interface SingleJobState {
  kind: "single";
  jobId: string;
  role: string;
  label: string;
  startedAt: number;
  abort: AbortController;
  /**
   * Who consumes the eventual result.
   *
   *   "pm" (default) — the parent PM session. On completion we push a
   *   formatted report to PM via `pi.sendUserMessage(report, { deliverAs:
   *   "steer" })` so the next PM turn picks it up as `[ensemble:async] …`.
   *   This is the contract every dispatch tool (dispatch_specialist,
   *   dispatch_parallel, adversarial_loop, dispatch_lens_review) relies on.
   *
   *   "driver" — the in-process work-driver (PR1 of the workflow-graph
   *   compilation). The driver awaits the `completion` promise returned by
   *   `startJob` directly. We MUST NOT also send the steer report — that
   *   would inject an `[ensemble:async]` user message PM didn't ask for and
   *   confuse the next turn. Driver-owned jobs are 100% in-process; the
   *   completion promise IS the contract.
   *
   * This single field is the integration seam that lets PM-tool dispatch
   * and driver dispatch coexist on the same async-jobs primitive without a
   * second consumer racing for the result.
   */
  ownerKind: "pm" | "driver";
  /**
   * True when this job is an orchestrator that spawns its OWN inner children
   * sequentially (adversarial_loop + future orchestrators). Set at
   * work-function entry via `markOrchestrator`. Independent of whether a
   * child is active right now — so `dispatch_peek` / `dispatch_steer` can
   * still recognise the job as orchestrator-shape and return the
   * "between rounds" status when activeChild is undefined.
   */
  isOrchestrator?: boolean;
  /**
   * For orchestrator-shaped jobs — pointer to whichever inner child is
   * running right now. Updated by the orchestrator's work function via
   * `setOrchestratorActiveChild`. Read by `dispatch_peek` (to surface the
   * active child's last text) and `dispatch_steer` (to route stdin writes
   * to the currently-running inner child). Cleared between rounds →
   * undefined when the orchestrator is idle between phases.
   */
  activeChild?: {
    role: string;
    label: string;
    /** Dispatch-deck key for the active inner spawn (`${runId}/${tag}`). */
    deckKey: string;
    /** Stdin handle for the active inner Pi --mode rpc child. */
    stdin: Writable;
    startedAt: number;
  };
}

export interface BatchMemberJobState {
  kind: "batch-member";
  jobId: string;
  role: string;
  label: string;
  startedAt: number;
  abort: AbortController;
  batchId: string;
  /**
   * #1389 — set when the batch's setup threw after this member started, so
   * the member was killed rather than run. Its in-flight `work` promise still
   * settles, and the settle handlers read this before touching the registry,
   * the deck, the live buffer or the orchestrator's completion counter — a
   * dead member must not advance a batch that has already errored to its
   * caller. Optional because a member owns no other lifecycle flag today.
   */
  killedBySetupFailure?: boolean;
  /**
   * The process this member's spawn handed us, recorded by `onStdin`.
   *
   * The release path needs the handle and not merely the key: `childHandles`
   * says a member registered but not WHICH child registered, and a teardown that
   * unregisters by key alone drops the entry a newer child under the same id
   * just took. Optional because a member whose work never started a child has
   * none.
   */
  child?: ChildProcess;
}

export interface BatchOrchestratorJobState {
  kind: "batch-orchestrator";
  jobId: string;
  role: string; // synthetic, describes the batch ("dispatch_parallel", "lens_review")
  label: string;
  startedAt: number;
  abort: AbortController;
  size: number;
  completed: number;
}

export type JobState = SingleJobState | BatchMemberJobState | BatchOrchestratorJobState;

// Hard cap on concurrent jobs. Realistic upper bound: a six-pass lens review
// (1 orchestrator + 6 members) plus a parallel batch (1 + ≤8 members) plus a
// few outstanding singles ≈ 25. 50 leaves comfortable headroom; pathological
// dispatch-without-settle scenarios (e.g., a bug in a settle path) are caught
// before the map grows unbounded. Members count against the same cap as
// orchestrators because they share the same memory profile and abort tree.
export const MAX_JOBS = 50;
export const jobs = new Map<string, JobState>();

export function newJobId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Per-job child handle — exposes the child's stdin so dispatch_steer (#153)
 * can write `{ type: "steer", message }` RPC commands to a running child.
 * Lives in `childHandles` for the duration of the job; cleared on settle.
 */
export interface ChildHandle {
  stdin: Writable;
  label: string;
  role: string;
  /**
   * Abort for a child that owns no job (adversarial round / lens children):
   * their id is a deck key, absent from `jobs`, so `killJob` reaches them
   * only through this. Unset for startJob children — the job's abort is
   * their kill.
   */
  kill?: () => void;
}

export const childHandles = new Map<string, ChildHandle>();

/**
 * #799 — the parent Pi's API, registered once at extension load so code that
 * spawns children WITHOUT a pi in scope (lens children, adversarial round
 * children — they are `spawnSpecialist` calls, not startJob callers) can
 * still deliver the slow-run PM notice through `notifyAgent`. Always present
 * in a running extension (registered from commands.ts before any dispatch
 * exists); undefined only in bare test processes.
 */
let parentApi:
  | Pick<import("@earendil-works/pi-coding-agent").ExtensionAPI, "sendUserMessage">
  | undefined;

export function setParentExtensionApi(api: unknown): void {
  if (
    api &&
    typeof api === "object" &&
    typeof (api as { sendUserMessage?: unknown }).sendUserMessage === "function"
  ) {
    parentApi = api as typeof parentApi;
  }
}

export function getParentExtensionApi():
  | Pick<import("@earendil-works/pi-coding-agent").ExtensionAPI, "sendUserMessage">
  | undefined {
  return parentApi;
}

/**
 * Register a child's stdin handle under an id of the CALLER's choice.
 * #799 — lens children (`${runId}/${tag}`) and adversarial round children own
 * no job id: they are spawned directly (not through startJob), so nothing
 * put their handle in this map, and `dispatch_steer` / `dispatch_peek`
 * answered "No such running job" for the operator's slowest children.
 * They now register under their deck key — the id `dispatch_peek` shows —
 * so `steerChild` resolves the peeked id to a live handle. `startJob` /
 * `startBatch` keep using `.set` directly (their ids ARE job ids); this
 * helper exists so the non-job paths can share the same map.
 *
 * `kill` makes the same id killable: `dispatch_kill` answered "No such job"
 * for exactly the id a slow-run notice and `dispatch_peek` had just named,
 * because these children are in no job map and the driver's loop signal is
 * never aborted — nobody could stop a hung review child.
 */
export function registerChildHandle(
  id: string,
  stdin: Writable,
  label: string,
  role: string,
  kill?: () => void,
  child?: ChildProcess,
): void {
  childHandles.set(id, { stdin, label, role, ...(kill ? { kill } : {}) });
  // The handle, not just the stdin: a kill of this id signals the process it
  // launched (see `liveByKey` in spawn-kill.ts). A key that still names a live
  // child KEEPS it — overwriting would make the incumbent unkillable — and the
  // refusal is traced rather than swallowed, because two live children under one
  // deck key is a bug in whoever registered them.
  if (child !== undefined && !registerKeyedChild(id, child)) {
    traceWarn(`spawn-kill: refused to replace the live child keyed as ${id}`);
  }
}

/** Test-only: drop the registered parent api (the module singleton is shared
 * across the test process). */
export function clearParentExtensionApiForTesting(): void {
  parentApi = undefined;
}

/** Look up a running child's stdin + label by jobId. Used by dispatch_steer.
 *  Returns undefined when the job has already settled (stdin handle cleaned up). */
export function getChildHandle(jobId: string): ChildHandle | undefined {
  return childHandles.get(jobId);
}

/**
 * Orchestrator active-child registry — used by adversarial_loop (and any
 * future orchestrator that fans out internally) to publish "which inner
 * child is running right now" so `dispatch_peek` and `dispatch_steer` can
 * resolve an orchestrator jobId to the active inner child transparently.
 *
 * Pass `null` to clear (between rounds, or after the orchestrator settles).
 * Pass a child descriptor when starting a new inner phase. The descriptor
 * carries the inner spawn's deck key (for peek to look up live state) and
 * stdin handle (for steer to write into).
 */
export function setOrchestratorActiveChild(
  jobId: string,
  child: { role: string; label: string; deckKey: string; stdin: Writable } | null,
): void {
  const state = jobs.get(jobId);
  if (!state || state.kind !== "single") return;
  if (child === null) {
    state.activeChild = undefined;
  } else {
    state.activeChild = { ...child, startedAt: Date.now() };
  }
}

/**
 * Look up the orchestrator's active inner child. Returns undefined when the
 * jobId isn't an orchestrator, or when the orchestrator is between rounds
 * (no active inner child right now). Used by `dispatch_peek` to surface the
 * active child's live state, and by `dispatch_steer` to route the steer.
 */
export function getOrchestratorActiveChild(
  jobId: string,
):
  | { role: string; label: string; deckKey: string; stdin: Writable; startedAt: number }
  | undefined {
  const state = jobs.get(jobId);
  if (!state || state.kind !== "single") return undefined;
  return state.activeChild;
}

/**
 * Mark a job as orchestrator-shaped — called by the orchestrator's work
 * function at entry, BEFORE the first inner round. Tells `dispatch_peek`
 * and `dispatch_steer` to use the active-child resolution path instead of
 * the regular deck snapshot lookup. Idempotent.
 */
export function markOrchestrator(jobId: string): void {
  const state = jobs.get(jobId);
  if (!state || state.kind !== "single") return;
  state.isOrchestrator = true;
}

/**
 * Probe: is this jobId orchestrator-shaped? True if its work function
 * called `markOrchestrator`. Independent of whether an inner child is
 * currently active — so peek/steer can recognise the job between rounds
 * and return the explicit "between rounds" status.
 */
export function isOrchestratorJob(jobId: string): boolean {
  const state = jobs.get(jobId);
  if (!state || state.kind !== "single") return false;
  return state.isOrchestrator === true;
}

/**
 * Probe: does this job belong to a running /work driver cycle rather than to
 * the PM? The PM-facing surfaces (status, peek, kill, the slow-run notice)
 * print the answer: a PM once took the driver's develop child for a job it
 * had mis-dispatched itself, killed it, and put a second developer in the
 * driver's worktree. Inner adversarial/lens children own no job, so they
 * are never driver-owned here.
 */
export function isDriverOwnedJob(jobId: string): boolean {
  const state = jobs.get(jobId);
  return state?.kind === "single" && state.ownerKind === "driver";
}

/** What every PM-facing surface says about a driver-owned child. */
export const DRIVER_OWNED_NOTICE =
  "This is the running /work driver's own child, NOT a job you dispatched: the driver chose its worktree and brief, is awaiting it, and retries or parks by itself when it fails. Slow is not wrong — do not kill it to re-dispatch your own, and never dispatch a developer or ops into the cycle's worktree.";

/** "#112" / "#10, #11" — the issues the live cycles in this process own. */
function liveIssuesText(): string {
  return liveCycleIssues()
    .map((n) => `#${n}`)
    .join(", ");
}

/**
 * DRIVER_OWNED_NOTICE plus the issues the live cycle owns (#1361). Without
 * them a PM named the child's issue from memory, got it wrong, and spent
 * twelve minutes working an issue the cycle was never given.
 */
export function driverOwnedNotice(): string {
  const issues = liveIssuesText();
  if (!issues) return DRIVER_OWNED_NOTICE;
  return `${DRIVER_OWNED_NOTICE} The /work cycle in this session owns ${issues} and no other issue: this child works on that, whatever number you remember.`;
}

/** The short owner tag on dispatch_status and dispatch_peek rows. */
export function driverOwnerTag(): string {
  const issues = liveIssuesText();
  return `owned by the /work driver${issues ? ` (cycle ${issues})` : ""}, not you`;
}

/**
 * Job-issue mapping — associates a jobId with the GitHub issue(s) it is
 * running for. Populated by the work driver so `/work-status <jobId>`
 * can resolve a running cycle back to its state file on disk.
 * Keyed by jobId → issue numbers; a single jobId may drive multiple
 * issue groups internally, but for /work-status we only need the primary.
 *
 * Lives here alongside the job-state map so lookups are O(1) and
 * consistent with the registry's ownership model.
 */
const jobIssues = new Map<string, number[]>();

/** Associate a jobId with the issue(s) it is running for. */
export function setJobIssues(jobId: string, issues: number[]): void {
  jobIssues.set(jobId, issues);
}

/** Look up the issue number(s) for a running job. Returns undefined when unknown. */
export function getJobIssues(jobId: string): number[] | undefined {
  return jobIssues.get(jobId);
}

/** Remove a jobId from the issue mapping. Called in the job settle path. */
export function clearJobIssues(jobId: string): void {
  jobIssues.delete(jobId);
}

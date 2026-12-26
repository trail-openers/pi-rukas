/**
 * work-driver-cause-table — the closed cause-class vocabulary (#1675).
 *
 * The four classes answer one question for a person reading a park: what kind
 * of thing has to change before this cycle can succeed?
 *
 *   issue       — the issue (or the PR it names) asks for something only a
 *                 person can decide: an underspecified or already-done spec, a
 *                 protected path that needs an operator grant, a stale PR.
 *   change      — the cycle's own code still fails its gates: a verify check
 *                 names a failing line, a review blocks, a fence was crossed.
 *   environment — the world around the cycle failed: a provider outage or
 *                 quota, a timeout, a host that refused a process, a permission
 *                 or guard denial, a base branch that was already red.
 *   pi-rukas    — a driver defect or an internal inconsistency. The user cannot
 *                 act on it; the handoff says so.
 */

export const CAUSE_CLASSES = ["issue", "change", "environment", "pi-rukas"] as const;
export type CauseClass = (typeof CAUSE_CLASSES)[number];

/**
 * lean-direct-base-verify-record — the direct step's pre-dispatch base check.
 *
 * This is disclosure, not another gate verdict. It records what the cheap base probe actually did,
 * including skips and unreadable answers, and the wall time a green cycle paid for it. The direct
 * outcome keeps its existing `kind`; only a confirmed red base uses the fall-through reason.
 */

export const DIRECT_BASE_VERIFY_STATUSES = ["green", "red", "unknown", "skipped"] as const;
export type DirectBaseVerifyStatus = (typeof DIRECT_BASE_VERIFY_STATUSES)[number];

/** What one pre-dispatch probe of the run's base fast tier observed. */
export interface DirectBaseVerifyRecord {
  status: DirectBaseVerifyStatus;
  /** Base probe attempts made by this check (a red check makes two). */
  runs: number;
  /** The check's own wall clock, in seconds, including checkout and provisioning. */
  seconds: number;
  /** The observation or skip reason, including the failing output tail for a confirmed red. */
  reason: string;
  /** A red is parked only when two fresh base checkouts agreed on red. */
  parked?: true;
}

const REASON_CAP = 4000;

/** Why a persisted pre-dispatch record is not one the direct step may carry. */
export function directBaseVerifyProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directBaseVerify must be an object";
  const v = value as Record<string, unknown>;
  if (
    typeof v.status !== "string" ||
    !DIRECT_BASE_VERIFY_STATUSES.includes(v.status as DirectBaseVerifyStatus)
  )
    return `outcome directBaseVerify.status must be one of ${DIRECT_BASE_VERIFY_STATUSES.join(", ")}`;
  if (!Number.isInteger(v.runs) || (v.runs as number) < 0 || (v.runs as number) > 2)
    return "outcome directBaseVerify.runs must be 0, 1 or 2";
  if (typeof v.seconds !== "number" || !Number.isFinite(v.seconds) || v.seconds < 0)
    return "outcome directBaseVerify.seconds must be a non-negative number";
  if (typeof v.reason !== "string" || v.reason.trim() === "")
    return "outcome directBaseVerify.reason must be a non-empty string";
  if (v.reason.length > REASON_CAP)
    return `outcome directBaseVerify.reason must be at most ${String(REASON_CAP)} characters`;
  if (v.parked !== undefined && v.parked !== true)
    return "outcome directBaseVerify.parked must be true when present";
  if (v.status === "skipped" && v.runs !== 0)
    return "outcome directBaseVerify.skipped must not claim a probe run";
  if (v.status === "green" && v.runs !== 1)
    return "outcome directBaseVerify.green must record one probe run";
  if (v.status === "red" && (v.runs !== 2 || v.parked !== true))
    return "outcome directBaseVerify.red must record two agreeing runs and parked=true";
  if (v.parked === true && v.status !== "red")
    return "outcome directBaseVerify.parked is only valid for a confirmed red";
  return undefined;
}

/** Rebuild only the fields the record rule admitted. */
export function buildDirectBaseVerify(value: unknown): DirectBaseVerifyRecord | undefined {
  if (directBaseVerifyProblem(value) !== undefined) return undefined;
  const v = value as DirectBaseVerifyRecord;
  return {
    status: v.status,
    runs: v.runs,
    seconds: v.seconds,
    reason: v.reason,
    ...(v.parked === true ? { parked: true as const } : {}),
  };
}

/** The outcome-field splice used by the durable record loader. */
export function directBaseVerifyField(oc: Record<string, unknown>): {
  directBaseVerify?: DirectBaseVerifyRecord;
} {
  if (oc.directBaseVerify === undefined) return {};
  const record = buildDirectBaseVerify(oc.directBaseVerify);
  return record === undefined ? {} : { directBaseVerify: record };
}

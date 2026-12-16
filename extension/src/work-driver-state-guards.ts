/**
 * work-driver-state-guards — the leaf shape a start that will not run carries,
 * and the repeat-park refusal's recognisable prefix.
 *
 * The pre-loop guards produce a `StartRefusal`, the headless projection reads
 * one; the leaf lets both name the shape without importing each other.
 */

/** The prefix a repeat-park refusal's reason carries, recognised by
 *  `isRepeatParkRefusal` wherever the reason is read back. */
export const REPEAT_PARK_REFUSAL_PREFIX = "repeat-park: ";

/** A start that will not run, refused before any step is dispatched. `reason`
 *  is the prose the driver returns on `{started:false}` and what the notify
 *  quotes; `repeatPark` is set only by the #1743 repeat-park guard — absent on
 *  every other pre-loop refusal, which has no record behind it. */
export interface StartRefusal {
  reason: string;
  repeatPark?: RepeatParkVerdict;
}

/** The #1743 guard's record reading: the covered park this cycle repeats. */
export interface RepeatParkVerdict {
  /** The issue in the group whose record armed the refusal. */
  issue: number;
  cap: string;
  reason: string;
  count: number;
  deliveredCount: number;
  firstAt: number;
}

/** Outcome of a driver run call: `{started: true}`, or a refusal. */
export type DriverOutcome = { started: true } | ({ started: false } & StartRefusal);

/** Is this refusal reason the repeat-park guard's? */
export function isRepeatParkRefusal(reason: string): boolean {
  return reason.startsWith(REPEAT_PARK_REFUSAL_PREFIX);
}

/** The guard's sentence for one repeat-park verdict. */
export function repeatParkVerdictReason(verdict: RepeatParkVerdict): string {
  return `#${verdict.issue} ${verdict.cap} (${verdict.reason}) already parked ${verdict.count} times for this issue body`;
}
